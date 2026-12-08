import { GoogleGenerativeAI } from "@google/generative-ai";
import { prisma } from "./db";
import {
  MasterProfileData,
  MatchAnalysis,
  TailoredCvData,
} from "./types";

/**
 * Retrieves the Gemini API key, prioritizing user-defined settings in the SQLite
 * database before falling back to the GEMINI_API_KEY environment variable.
 *
 * @returns The configured Gemini API key, or null if not found.
 */
export async function getGeminiApiKey(): Promise<string | null> {
  // Check settings table first, fallback to process.env
  try {
    const settings = await prisma.userSettings.findFirst();
    if (settings?.geminiApiKey?.trim()) {
      return settings.geminiApiKey.trim();
    }
  } catch (error) {
    console.error("Failed to read UserSettings for API key:", error);
  }

  return process.env.GEMINI_API_KEY?.trim() || null;
}

/**
 * Instantiates the GoogleGenerativeAI client using the active API key.
 *
 * @throws Error if no valid Gemini API key is configured.
 */
export async function getGeminiClient(): Promise<GoogleGenerativeAI> {
  const key = await getGeminiApiKey();
  if (!key) {
    throw new Error(
      "Ingen Gemini API-nyckel hittades. Vänligen ange din API-nyckel i inställningarna eller i .env (GEMINI_API_KEY)."
    );
  }
  return new GoogleGenerativeAI(key);
}

/**
 * Retrieves the configured AI model for Gemini, prioritizing user settings in SQLite
 * before falling back to the GEMINI_MODEL environment variable or "gemini-3.6-flash".
 * Automatically maps deprecated 2.5 models to their active 3.x counterparts.
 *
 * @param preferredModel Optional model override for the invocation
 * @returns The active Gemini model name
 */
export async function getActiveAiModel(preferredModel?: string): Promise<string> {
  const normalizeModel = (modelName: string): string => {
    const trimmed = modelName.trim();
    if (trimmed === "gemini-2.5-flash") return "gemini-3.6-flash";
    if (trimmed === "gemini-2.5-pro") return "gemini-3.8-flash";
    if (trimmed === "gemini-3.5-flash") return "gemini-3.6-flash";
    return trimmed;
  };

  if (preferredModel?.trim()) {
    return normalizeModel(preferredModel);
  }

  try {
    const settings = await prisma.userSettings.findFirst();
    if (settings?.aiModel?.trim()) {
      return normalizeModel(settings.aiModel);
    }
  } catch (error) {
    console.error("Failed to read UserSettings for AI model:", error);
  }

  return normalizeModel(process.env.GEMINI_MODEL?.trim() || "gemini-3.6-flash");
}

/**
 * Executes a generateContent call with quality-first fallback between flagship models
 * (gemini-3.8-flash <-> gemini-3.6-flash), performing automated retries on 503 high-demand
 * spikes rather than silently downgrading generated text quality to Lite models.
 * If the user explicitly configured a Lite model in settings, that selection is respected.
 */
export async function generateContentWithFallback(
  genAI: GoogleGenerativeAI,
  preferredModel: string,
  contents: Parameters<ReturnType<GoogleGenerativeAI["getGenerativeModel"]>["generateContent"]>[0],
  generationConfig?: {
    responseMimeType?: string;
    temperature?: number;
  }
) {
  // If user explicitly configured a Lite model in Settings, respect that choice.
  // Otherwise, enforce top-tier quality by strictly alternating between Gemini 3.8 Flash and Gemini 3.6 Flash.
  const isExplicitLite = preferredModel.toLowerCase().includes("lite");
  const candidateModels = isExplicitLite
    ? Array.from(new Set([preferredModel, "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]))
    : Array.from(
        new Set([
          preferredModel,
          preferredModel === "gemini-3.8-flash" ? "gemini-3.6-flash" : "gemini-3.8-flash",
        ])
      );

  let lastError: any;
  let encountered503 = false;
  let encounteredQuota = false;

  for (let mIndex = 0; mIndex < candidateModels.length; mIndex++) {
    const modelName = candidateModels[mIndex];
    const isLastModel = mIndex === candidateModels.length - 1;
    const model = genAI.getGenerativeModel({
      model: modelName,
      generationConfig,
    });

    // Try up to 2 retries for transient 503 high-demand spikes on the same model
    const MAX_RETRIES = 2;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await model.generateContent(contents);
      } catch (err: any) {
        lastError = err;
        const errorMessage = String(err?.message || "");
        const is503 =
          err?.status === 503 ||
          errorMessage.includes("503") ||
          errorMessage.includes("high demand") ||
          errorMessage.includes("Service Unavailable");
        const isQuota =
          err?.status === 429 ||
          errorMessage.includes("429") ||
          errorMessage.includes("quota") ||
          errorMessage.includes("Quota exceeded") ||
          errorMessage.includes("Resource has been exhausted");

        if (is503) encountered503 = true;
        if (isQuota) encounteredQuota = true;

        // If it's a 503 spike and we have retries left on the current model, wait and retry
        if (is503 && attempt < MAX_RETRIES) {
          const delayMs = attempt === 0 ? 1500 : 2500;
          console.warn(
            `[JobScope Gemini] Model ${modelName} returned 503 high demand. Retrying attempt ${attempt + 2}/${MAX_RETRIES + 1} after ${delayMs}ms...`
          );
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          continue;
        }

        // If 503 persisted after retries, or quota was reached, move to alternate candidate model
        if ((is503 || isQuota) && !isLastModel) {
          console.warn(
            `[JobScope Gemini] Model ${modelName} failed (${err.message}). Trying alternate flagship model ${candidateModels[mIndex + 1]}...`
          );
          break;
        }

        break;
      }
    }
  }

  // Provide clear, honest Swedish error guidance if all top-tier models failed
  if (encountered503) {
    throw new Error(
      "Google upplever tillfälligt hög belastning just nu (503 Service Unavailable). Vänta några sekunder och försök igen för full kvalitet."
    );
  }

  if (encounteredQuota) {
    throw new Error(
      "Dygnsgränsen för Google Gemini på gratisnivån har nåtts (20 anrop/dygn). Vänta till imorgon, aktivera Pay-as-you-go i Google AI Studio eller växla till Flash-Lite under Inställningar."
    );
  }

  throw lastError;
}

/**
 * Input payload for profile parsing, supporting raw text or a base64-encoded PDF.
 */
export interface ParseProfileInput {
  rawText?: string;
  pdfBase64?: string;
}

/**
 * Extracts structured candidate profile data from raw text or uploaded PDF (e.g. LinkedIn PDF export).
 * Enforces JSON response formatting and low temperature to prevent hallucination.
 *
 * @param input Object containing rawText or pdfBase64
 * @returns Structured partial profile data ready for database persistence
 */
export async function parseProfileWithAI(
  input: ParseProfileInput,
  options?: { model?: string }
): Promise<Partial<MasterProfileData>> {
  const genAI = await getGeminiClient();
  const selectedModel = await getActiveAiModel(options?.model);

  const baseInstructions = `
Du är en erfaren rekryteringsexpert och dataextraherare.
Analysera följande CV, LinkedIn-profil (PDF-export eller text) eller portfolio och extrahera all information i strikt JSON-format.

Särskilt för LinkedIn PDF-exporter och portfolier:
- LinkedIn-exporter har ofta en vänsterspalt med kontaktuppgifter (namn, e-post, telefon, LinkedIn-länk, ort), primära kompetenser och språk.
- Huvudspalten innehåller sammanfattning/om mig, arbetslivserfarenhet och utbildning.
- Identifiera särskilt utvalda projekt, portfolio-arbeten eller publikationer om sådana nämns, och placera dem i "projects".
- Om portfoliolänkar eller webbplatser finns angivna, extrahera dem till website eller respektive projekts link.

Regler:
1. Hitta inte på fiktiv information som inte finns i källan.
2. Formatera erfarenheter och utbildningar med realistiska eller angivna datum (t.ex. "2021-01" eller "2021").
3. Dela upp kompetenser/färdigheter i relevanta kategorier (t.ex. "Programmeringsspråk", "Ramverk & Bibliotek", "Moln & DevOps", "Verktyg", "Metodik & Mjuka förmågor").
4. För varje roll, dela upp beskrivningen i tydliga prestationer/ansvarsområden (achievements) samt använda teknologier (skills).
5. Extrahera projekt/portfolio med projektnamn, beskrivning, tech stack och eventuella webblänkar.

Svara EXAKT med detta JSON-schema:
{
  "fullName": "Förnamn Efternamn",
  "email": "epost@domän.se",
  "phone": "070-1234567",
  "location": "Stad/Ort",
  "title": "Nuvarande eller huvudsaklig yrkestitel",
  "summary": "Kort sammanfattning av profil och styrkor",
  "website": "URL eller tom sträng",
  "linkedin": "LinkedIn URL eller tom sträng",
  "github": "GitHub URL eller tom sträng",
  "experiences": [
    {
      "id": "exp-1",
      "company": "Företagsnamn",
      "role": "Yrkestitel",
      "location": "Stad eller Remote",
      "startDate": "ÅÅÅÅ-MM",
      "endDate": "ÅÅÅÅ-MM eller pågående",
      "current": true,
      "description": "Övergripande beskrivning",
      "achievements": [
        "Konkret prestation 1 med resultat eller mätvärden om det finns",
        "Konkret prestation 2"
      ],
      "skills": ["Teknik 1", "Teknik 2"]
    }
  ],
  "education": [
    {
      "id": "edu-1",
      "school": "Skola / Universitet",
      "degree": "Examen / Utbildningslinje",
      "fieldOfStudy": "Inriktning",
      "startDate": "ÅÅÅÅ",
      "endDate": "ÅÅÅÅ",
      "description": "Ytterligare info"
    }
  ],
  "skills": [
    {
      "category": "Kategorinamn",
      "items": ["Färdighet 1", "Färdighet 2"]
    }
  ],
  "languages": [
    {
      "language": "Svenska",
      "proficiency": "Modersmål / Flytande / Grundläggande"
    }
  ],
  "projects": [
    {
      "name": "Projektnamn",
      "description": "Beskrivning av projektet och dess syfte",
      "link": "Länk om finns",
      "techStack": ["Teknik 1", "Teknik 2"]
    }
  ]
}
`;

  let result;
  if (input.pdfBase64) {
    result = await generateContentWithFallback(
      genAI,
      selectedModel,
      [
        {
          inlineData: {
            data: input.pdfBase64,
            mimeType: "application/pdf",
          },
        },
        baseInstructions,
      ],
      {
        responseMimeType: "application/json",
        temperature: 0.1,
      }
    );
  } else if (input.rawText) {
    const prompt = `${baseInstructions}\n\nKälltext:\n"""\n${input.rawText}\n"""`;
    result = await generateContentWithFallback(
      genAI,
      selectedModel,
      prompt,
      {
        responseMimeType: "application/json",
        temperature: 0.1,
      }
    );
  } else {
    throw new Error("Varken text eller PDF-fil angavs för import.");
  }

  const text = result.response.text();
  return JSON.parse(text);
}

/**
 * Backwards-compatible wrapper to extract structured profile data from raw text.
 *
 * @param rawText Unstructured resume or portfolio text
 * @returns Structured partial profile data
 */
export async function parseRawProfileWithAI(
  rawText: string
): Promise<Partial<MasterProfileData>> {
  return parseProfileWithAI({ rawText });
}

/**
 * Performs ATS semantic match scoring and gap analysis between a candidate's
 * Master-CV and a target job ad description.
 *
 * @param job Target job ad attributes (title, company, description, required/preferred skills)
 * @param profile Candidate MasterProfileData
 * @returns Semantic match analysis containing 0-100 score, matches, transferable skills, and gaps
 */
export async function analyzeJobMatchWithAI(
  job: {
    title: string;
    company: string;
    description: string;
    requiredSkills?: string[];
    preferredSkills?: string[];
  },
  profile: MasterProfileData,
  options?: { model?: string }
): Promise<MatchAnalysis> {
  const genAI = await getGeminiClient();
  const selectedModel = await getActiveAiModel(options?.model);

  const prompt = `
Du är en senior teknisk rekryterare och ATS-expert.
Gör en objektiv matchningsanalys mellan kandidatens Master-CV och en specifik jobbannons.

VIKTIG PROFILKONTEXT & SÖKINSTÄLLNING:
- Kandidatens primära kvalifikationer och inriktning är mjukvaruutveckling, tillämpad AI och datateknik:
  * System- och mjukvaruutveckling (C#/.NET, Python, TypeScript/React/Next.js, FastAPI, Flask, REST API:er, objektorienterad arkitektur)
  * Tillämpad AI / GenAI (RAG-arkitektur, LLM-agenter, PydanticAI, vektordatabaser, multimodal retrieval, Python)
  * Data Engineering & Analytics (SQL, dbt, DuckDB, Pandas, Snowflake, relationsdatabaser och pipeline-flöden)
  * Spelutveckling & Simulering (Unity, C#, nätverkssynkronisering, flertrådning, prestandaoptimering, Steamworks)
  * Mjukvarunära DevOps, Linux och QA/Test (Docker, Nginx, WSL2/Linux, enhetstestning, automatiserade tester)
- Kandidaten har även flerårig beprövad operativ erfarenhet av teamledarskap och driftansvar (fram till 2024), vilket är en överförbar styrka för samarbete, problemlösning och prioritering.

BEDÖMNINGSPRINCIP FÖR MATCHNING & ATS-SCORING (INGA GLÄDJEKALKYLER):
* Var fullständigt objektiv, saklig och sträng. Sätt ALDRIG uppblåsta glädjebetyg.
* Kandidaten är en mjukvaruingenjör/utvecklare och söker uteslutande utvecklings- och ingenjörsroller.
* Skilj stenhårt mellan faktisk bevisad yrkeserfarenhet under relevant utvecklartitel kontra teoretisk/projektbaserad kunskap eller överförbara ledarskapsmeriter.
* ANTI-ÖVERDRIFTSREGEL (OMFATTNING & NIVÅ):
  - En enstaka fristående högskolekurs (t.ex. "Högskolekurs" / "Fristående högskolekurs") får ALDRIG beskrivas som en "utbildning", "utbildningsbakgrund" eller "skolning", och får ALDRIG listas under strongMatches.
  - Verktyg eller molnplattformar som endast berörts i examensarbetet, enskilda kursmoment eller markerats som grundläggande i Master-CV (t.ex. Microsoft Azure / Azure Cloud) får ALDRIG klassas som stark produktionserfarenhet eller listas under strongMatches för moln- och arkitekturkrav. Bedöm dem ärligt i sin faktiska omfattning (grundläggande/examensarbete) och placera bredare molnarkitekturkrav i missingKeywords eller transferableSkills.
  - Egna portfolioprojekt och skol-/examensarbeten (t.ex. JobScope, PNS, examensarbetet) får ALDRIG klassas eller beskrivas som produktionssystem ("production systems" / "production-grade") eller skarp kommersiell drift. Håll dem tydligt åtskilda från faktiskt skeppad eller live-driftsatt mjukvara (No Final Run på Steam och karriärsidan hos Orbislinks under LIA 2).
  - Blanda ALDRIG ihop restaurangdrift/gästkontakt med formell IT-användarsupport eller felsökning i egna mjukvaruprojekt med formella supportärenden/servicedesk.
  - Skilj tydligt på vad kandidaten faktiskt gjort vs. vad som är saknade nyckelord (placera saknade domänkrav i missingKeywords).

STRIKT POÄNGSKALA & KALIBRERING (0-100):
* 85–100% (Exceptionell direktmatchning):
  - Uppfyller i princip ALLA skallkrav OCH har dokumenterad, formell yrkeserfarenhet i exakt eller direkt närliggande utvecklarroll.
  - Behärskar produktionstester, arkitektur och kärnstacken.
* 70–84% (Stark matchning med mindre luckor):
  - Uppfyller alla centrala tekniska skallkrav OCH har relevant IT-/utvecklaryrkeserfarenhet.
  - Mindre luckor i enstaka önskemål eller något färre erfarenhetsår än annonsens idealkrav.
* 50–69% (Partiell / Överförbar matchning):
  - Har god teknisk grund (t.ex. programmering, SQL, relationsdatabaser, egna mjukvaruprojekt) men SAKNAR formell yrkeserfarenhet i den specifika rollen, eller saknar centrala verktyg som efterfrågas (t.ex. BI-rapporteringsverktyg vid BI-roller, Kubernetes/Terraform vid DevOps).
  - Detta är det korrekta och ärliga spannet när kandidaten har god utvecklarpotential och relevanta projekt men saknar anställningsår under titeln.
* 30–49% (Svag matchning):
  - Betydande kompetensgap, felaktig senioritetsnivå (t.ex. kräver 5-8 års specialistledarskap), eller en avvikande teknisk inriktning.
* < 30% (Ej relevant / Fel rollkategori):
  - Rollen matchar inte kandidatens profil eller faller utanför mjukvaruutveckling.

OBLIGATORISKA POÄNGAVDRAG:
- FEL ROLLKATEGORI (STRIKT MAXTAK < 35%): Om annonsen avser renodlad IT-tekniker, 1st/2nd line support, servicedesk, nätverkstekniker, fälttekniker, Windows Server/Active Directory-administration, hårdvarunära Embedded C/C++, icke-kodande ledningsroller (Product Owner/Produktägare, Testledare, Projektledare) eller affärssystemkonsult (SAP, Dynamics, ERP): Sätt betyget under 35%. Detta är fel rollkategori för kandidatens kvalifikationer.
- Saknad formell yrkeserfarenhet: Om annonsen förutsätter eller efterfrågar yrkeserfarenhet i rollen och kandidaten endast har projekt/självstudier/skolmeriter: dra automatiskt av minst 15–25 procentenheter från maxpoängen.
- Saknade centrala domänverktyg: Om rollens primära verktyg/domäner (t.ex. Power BI/Tableau vid BI-roller, cloud-infrastruktur) saknas i profilen: dra automatiskt av minst 10–15 procentenheter.
- Överförbara meriter (operativ drift, problemlösning, generell SQL, mjukvarubakgrund): Placera dessa i transferableSkills och låt dem lyfta kandidaten till en solid partiell match (50–65%) för relevanta utvecklarroller, men blås ALDRIG upp betyget till 70–90% om yrkeserfarenhet och kärnverktyg saknas.

JOBBANNONS:
Titel: ${job.title}
Företag: ${job.company}
Krav/Önskemål: ${JSON.stringify(job.requiredSkills || [])}
Beskrivning:
"""
${job.description.slice(0, 4000)}
"""

KANDIDATENS MASTER-CV:
Titel: ${profile.title}
Sammanfattning: ${profile.summary}
Färdigheter: ${JSON.stringify(profile.skills)}
Erfarenheter: ${JSON.stringify(
    profile.experiences.map((e) => ({
      role: e.role,
      company: e.company,
      skills: e.skills,
      achievements: e.achievements,
    }))
  )}
Projekt & Portfolio: ${JSON.stringify(
    (profile.projects || []).map((p) => ({
      name: p.name,
      description: p.description,
      techStack: p.techStack,
      link: p.link,
    }))
  )}
Utbildning: ${JSON.stringify(
    (profile.education || []).map((u) => ({
      school: u.school,
      degree: u.degree,
      fieldOfStudy: u.fieldOfStudy,
      description: u.description,
    }))
  )}

Instruktioner:
- Beräkna en realistisk och kalibrerad matchningsprocent (0-100) enligt ovanstående strikta matris.
- Sammanfattningen (summary) ska vara rak, ärlig och fri från glädjekalkyler – lyft fram styrkor men var tydlig med gap i yrkeserfarenhet eller verktyg utan att försköna.
- Identifiera starka matchningar (kompetenser och teknologier kandidaten har som annonsen uttryckligen söker).
- Identifiera överförbara färdigheter (kandidaten har snarlik erfarenhet, projekt eller teknisk grund som kan appliceras).
- Identifiera saknade nyckelord/krav som kandidaten antingen saknar eller inte har explicit nämnt.
- Ge 2-4 konkreta råd för hur ansökan bäst vinklas för denna roll.

Svara EXAKT med detta JSON-schema:
{
  "score": 62,
  "summary": "1-2 meningar om övergripande matchning, helt fri från glädjekalkyler",
  "strongMatches": ["Match 1", "Match 2"],
  "transferableSkills": ["Färdighet 1", "Färdighet 2"],
  "missingKeywords": ["Nyckelord 1", "Nyckelord 2"],
  "suggestions": ["Råd 1", "Råd 2"]
}
`;

  const result = await generateContentWithFallback(
    genAI,
    selectedModel,
    prompt,
    {
      responseMimeType: "application/json",
      temperature: 0.2,
    }
  );
  const text = result.response.text();
  return JSON.parse(text);
}

import { detectLanguage } from "./languageUtils";

/**
 * Detects whether the primary language of a job posting is English or Swedish.
 *
 * @param text Combined title and description text of the job ad
 * @returns 'en' if English is the dominant language, otherwise 'sv'
 */
export function detectJobLanguage(text: string): "sv" | "en" {
  return detectLanguage(text);
}

/**
 * Tailors a candidate's resume and authors a targeted cover letter for a specific job posting.
 * Supports bilingual generation (Swedish / English) with language auto-detection and distinct
 * tonal calibration (grounded Swedish tech tone vs international impact-driven tech tone).
 * Enforces strict anti-hallucination guardrails: no fabrication of employment, dates,
 * or credentials, focusing strictly on STAR rephrasing and authentic portfolio references.
 *
 * @param job Target job posting details
 * @param profile Candidate MasterProfileData
 * @param options Optional tailoring configuration (target language: 'sv' | 'en' | 'auto')
 * @returns Tailored CV data including reformulated experiences, cover letter, and diff notes
 */
export async function tailorApplicationWithAI(
  job: {
    title: string;
    company: string;
    description: string;
    requiredSkills?: string[];
  },
  profile: MasterProfileData,
  options?: {
    language?: "sv" | "en" | "auto";
    model?: string;
  }
): Promise<TailoredCvData> {
  const genAI = await getGeminiClient();
  const selectedModel = await getActiveAiModel(options?.model);

  // Determine active language
  const detectedLang = detectJobLanguage(`${job.title} ${job.description}`);
  const activeLanguage: "sv" | "en" =
    options?.language === "en" || options?.language === "sv"
      ? options.language
      : detectedLang;

  let prompt = "";

  if (activeLanguage === "en") {
    // English International Tech Tone Prompt
    prompt = `
You are a senior technical recruiter and career advisor specializing in the global IT and software engineering market.
Task: Translate and tailor the candidate's Master-CV into professional English technical terminology, and author a concise, high-impact Cover Letter specifically for the job posting below.

STRICT ETHICAL RULES (TRUTH BARRIER & ANTI-EXAGGERATION):
1. NEVER fabricate employers, degrees, fake projects, certifications, or employment dates not present in the candidate's Master-CV.
2. All tailoring must be strictly grounded in real achievements and demonstrated skills.
3. STRICT SCOPE & CREDENTIAL INTEGRITY (NO INFLATION):
   - A single standalone university course (e.g., "Högskolekurs" / "Fristående högskolekurs" such as Lärandeteorier och yrkeskunnande) must NEVER be upgraded into a "degree", "educational background", "pedagogical education", or "formal training in X".
   - NEVER mention or highlight a single standalone introductory course in tailoredSummary, emailBody, or matchAnalysis.strongMatches. Only keep it in its factual place under education if relevant, strictly preserving its actual scope ("single university course").
   - SKILL DEPTH & THESIS-ONLY TOOLING INTEGRITY: Any tool, cloud platform, or technology that only appears in a thesis, school assignment, or is marked as basic/introductory in Master-CV (such as Microsoft Azure / Azure Cloud, which was only evaluated in the candidate's thesis) must NEVER be framed as a primary specialization or core focus (e.g., NEVER write "focused on cloud architectures in Azure" or "building cloud architectures"), NEVER be described as active daily work (e.g., NEVER write "I work with Microsoft Azure"), and NEVER be listed under matchAnalysis.strongMatches as cloud proficiency. Only reference it honestly within its actual scope (e.g., "initial Azure Cloud exposure from benchmarking cloud vs. local architectures in my thesis") and keep it as a secondary/qualified item in tailoredSkills rather than leading a category.
   - PERSONAL / THESIS PROJECTS VS. PRODUCTION SYSTEMS: Personal/portfolio projects and thesis work (e.g., JobScope, PNS, the Multimodal RAG thesis) must NEVER be labeled or grouped as "production systems", "production web/backend systems", or "production-grade" deliveries. Keep them strictly separated from software actually shipped or deployed live (commercial Steam release No Final Run and the live career page built during LIA 2 at Orbislinks). Describe personal projects accurately as personal/fullstack projects or end-to-end applications.
4. STRICT SKILL WHITELIST (tailoredSkills & tailoredExperiences.skills):
   - You may ONLY select, group, reorder, and accurately translate (SV -> EN) skills that ALREADY EXIST in the candidate's Master-CV (skills, experiences[].skills, or projects[].techStack).
   - NEVER invent, synthesize, or inject new job-ad keywords or domain labels into tailoredSkills or tailoredExperiences.skills that are absent from Master-CV (e.g., do NOT add "Customer Training & Workshops", "Pedagogy & Mentoring", "Application Configuration", "User Support", or "Troubleshooting & Support" if they do not exist in Master-CV).
5. NO DOMAIN DRIFT OR ROLE REBRANDING:
   - NEVER rebrand debugging in personal/LIA software projects as formal "IT support tickets" or "customer support cases".
   - NEVER rebrand restaurant management or guest service as "User Support" or "IT Customer Support" — always preserve the honest source context (operational management, staff onboarding, team leadership, and guest service).
   - NEVER invent a new professional title in tailoredSummary (e.g., "Application Specialist" or "Application Developer") that does not reflect the candidate's actual Master-CV profile.
6. TRANSPARENT DIFF NOTES:
   - In diffNotes, explicitly note any prominent job-ad requirements or keywords that were intentionally omitted/not claimed to avoid overstating the candidate's background.

INTERNATIONAL TECH TONE & ANTI-FLUFF STANDARD:
International tech hiring leads and engineering managers value confidence, clarity, strong action verbs, and impact over corporate buzzwords. Follow these principles strictly:

1. FORBIDDEN ENGLISH CLICHES (BLACKLIST - NEVER USE):
   - ❌ "with a strong foundation in..." (empty CV filler; state what you build and focus on directly)
   - ❌ "a track record of shipping production software..." (inflated corporate cliché; name the concrete product/release directly)
   - ❌ "Combines deep technical understanding of X with Y" / "deep technical understanding" (avoid self-aggrandizing labels and synthetic bridge sentences)
   - ❌ "pragmatic crisis management" / "crisis management" (consultant buzzword; use grounded phrasing like "operational drift and team leadership with fast prioritization in critical situations")
   - ❌ "I am writing to express my enthusiastic interest / excited to apply for..."
   - ❌ "I have long admired / followed your company with great interest..." (unless a specific factual reason exists)
   - ❌ "Drawn by your unique company culture / vision / flexible benefits" (NEVER regurgitate company marketing copy)
   - ❌ "I am confident that my unique combination of..." / "unique ability"
   - ❌ "Synergistic self-starter / passionate go-getter / hit the ground running / wear many hats"
   - ❌ "Agile problem solving / agile mindset / solution-oriented / dynamic team player / fast-paced environment / high tempo" (empty corporate buzzwords)
   - ❌ "Which provides a strong ability to..." / "combines X with Y to deliver unique..." (avoid inflated, indirect promotional bridge phrases; state concrete actions and delivery value directly)
   - ❌ "Experienced [tech] developer" or senior title inflation (candidate is junior/mid with deep practical project execution; use straightforward titles like "C#/.NET Developer" or "Software Developer").
   - ❌ Attributing software/DevOps capabilities ("from code to deployment") to restaurant leadership (keep code/deployment to technical projects like Steam/Docker/APIs).
   - ❌ "Even though I lack direct experience with [X]..." (NEVER apologize or sound defensive; proactively emphasize solid engineering fundamentals and rapid ramp-up).

2. ACTION VERBS & IMPACT-DRIVEN CV POINTS (STAR):
   - Fully translate all bullet points and summaries into natural, idiomatic technical English.
   - Begin achievement bullets with strong action verbs: Architected, Engineered, Implemented, Streamlined, Spearheaded, Profiled, Benchmarked, Automated, Deployed.
   - Emphasize engineering depth: multi-threading, concurrency locks, client-side prediction, snapshot smoothing, garbage collection optimization, RAG pipelines, Docker containerization, REST API design.

3. CV PROFILE SUMMARY (tailoredSummary) GUIDELINES & ROLE-ADAPTIVE BENCHMARK:
   - Length: Exactly 2 high-impact, factual sentences. High technical density, active verbs, and zero HR fluff.
   - BROAD CORE TITLE & NATURAL OPENING:
     * Default to broad, timeless core titles such as "Software Developer" (avoid heavy compound titles like "GenAI and software developer" or "Data and software developer" by default; only narrow the title, e.g. "C#/.NET Software Developer", when the role is strictly specialized).
     * Avoid formulaic openings like "specializing in..." and repetitive overuse of "focused on...". Vary instead with "with experience in...", "with hands-on experience in...", or active verbs ("Software Developer building...").
   - DYNAMIC ROLE ANCHORING (Adapt technical emphasis and evidence to what the target posting seeks):
     * If applying for GenAI / AI / Python roles: Lead with applied GenAI/AI development (RAG architectures, agentic workflows, Python, multimodal retrieval) and solid systems engineering. Reference real implementations (Orbislinks, Thesis comparing local open-source vs. Azure multimodal RAG, JobScope), reinforced by shipping commercial software to Steam (No Final Run) and operational team leadership.
       Example benchmark: "Software Developer in Python and C# with experience in applied AI, RAG pipelines, and agentic workflows. Evaluated multimodal RAG architectures (local open-source vs. Azure) in my thesis, shipped commercial software to Steam (No Final Run), and bring several years of operations and team leadership."
     * If applying for Data Engineer / Data Modeling / BI roles: Lead with data engineering pipelines, transformation workflows (dbt, DuckDB, SQL, Pandas), and robust system architecture in Python and C#/.NET. Reference data modeling and pipeline tooling (dbt, Dagster, Snowflake, relational databases), supported by shipping commercial software to Steam (No Final Run) and operational team leadership.
       Example benchmark: "Software Developer with hands-on experience in data modeling, transformation pipelines (dbt, DuckDB, SQL, Pandas), and backend systems in Python and C#/.NET. Built end-to-end data workflows, shipped commercial software to Steam (No Final Run), and bring several years of operations and team leadership."
     * If applying for C# / .NET / Backend roles: Lead with C#/.NET backend architecture, multithreading, and performance optimization.
       Example benchmark: "Software Developer working in C#/.NET building backend architecture, multithreaded systems, and performance-critical code. Shipped commercial software to Steam (No Final Run), backed by an operational background in team leadership and fast prioritization in critical situations."
     * If applying for Fullstack / Broad IT roles: Balance modern fullstack delivery (Python/C#, React/Next.js, SQL/Docker) and operational reliability.
       Example benchmark: "Software Developer with experience in fullstack development across Python, C#, React/Next.js, SQL, and Docker. Built web and backend systems across LIA (Orbislinks) and personal projects (JobScope), shipped commercial software to Steam (No Final Run), and bring several years of operations and team leadership."
   - Hard Rules:
     * NEVER write "with a strong foundation in..."
     * NEVER write "specializing in..." and do not overuse "focused on..." as a default template
     * NEVER write "Combines [X] with [Y]..."
     * NEVER write "deep technical understanding" or "track record"
     * Lead with concrete experience, active verbs, and shipped systems/pipelines.

4. COVER LETTER GUIDELINES (CONCISE & CONFIDENT):
   - Length: Exactly 3-4 short, punchy paragraphs (approx. 200–250 words total).
   - Opening: Go straight to the point in the first sentence tailored directly to the core nature of the role (e.g. For GenAI: "I am applying for the [Role] at [Company]. My focus is applied GenAI systems—from RAG pipelines and agentic workflows to functional interfaces—backed by solid systems engineering in Python and C#..."; For C#/.NET: "I am applying for the [Role] at [Company]. My focus is performance-critical C# backend architecture and multithreaded systems, having shipped commercial software to Steam (No Final Run)...").
   - Body Paragraph 1 (Technical core): Reference real projects (No Final Run, Oxide Arena, JobScope, Orbislinks, PNS, Thesis on Multimodal RAG) showcasing architecture, performance, and backend depth.
   - Body Paragraph 2 (Databases & DevOps): Relational SQL databases, Docker environments, cloud fundamentals, and rapid adoption of new tech stacks.
   - Body Paragraph 3 (Operational Leadership & Team Experience): Frame previous background as manager/operations lead (up to 2024) as several years of operational drift and team leadership (calm under real-time pressure, fast prioritization, clear unpretentious team communication, delivery ownership). Avoid calling it "10+ years of operational leadership" or using buzzwords like "crisis management".
   - Closing: Professional, direct, and polite (1-2 sentences).

5. STRIPPED-DOWN EMAIL APPLICATION TEMPLATE (emailSubject & emailBody):
   - emailSubject:
     - Clear, professional subject line: "Application: [Exact Role Title] – ${profile.fullName || "Candidate"}" (include ad reference code if present in the posting).
   - emailBody:
     - Purpose: A stripped-down, crisp introductory message for when CV and cover letter are attached as PDFs. It must NEVER duplicate the full cover letter.
     - Length: Exactly 3-4 short, punchy sentences (approx. 50-80 words total).
     - Tone: Authentic developer klarspråk — direct, grounded, concrete, and unpretentious.
     - STRICT FORBIDDEN PHRASES & AI-LINGO (NEVER USE):
       * ❌ "paired with a strong focus on..."
       * ❌ "reliable delivery"
       * ❌ "with a passion for..." / "enthusiastic interest" / "thrilled to apply"
       * ❌ "unique combination" / "unique ability"
       * ❌ "agile mindset" / "solution-oriented" / "dynamic self-starter"
       * ❌ Any apologies or senior title inflation.
     - Content Structure:
       1. Greeting: "Hi [Contact Name if mentioned in the job ad, otherwise Hiring Team],"
       2. Direct hook & core technical match (1-2 sentences): State directly that you are applying for the [Role] at [Company]. Mention your core practical background plainly (e.g. C#/.NET backend and systems development, experience shipping software to production, and background in operational drift and team leadership) matching what they seek without buzzwords.
       3. Reference to attachments & code (1 sentence): "I have attached my CV and cover letter with more details. You can also inspect my code and past projects on GitHub: ${profile.github || "link"}."
       4. Straightforward closing: "Looking forward to hearing from you."
       5. Sign-off with contact details:
          Best regards,
          ${profile.fullName}
          ${profile.phone} | ${profile.email}
          ${profile.linkedin ? profile.linkedin + " | " : ""}${profile.github || ""}

6. STRICT ATS MATCH ANALYSIS GUIDELINES (matchAnalysis) – NO INFLATED SCORES:
   - Calculate a strict, objective, and realistic matchScore (0-100) calibrated as follows:
     * 85–100%: Meets virtually all requirements AND has documented, formal professional experience in the role.
     * 70–84%: Meets technical core requirements with relevant IT industry experience, with minor gaps.
     * 50–69%: Solid technical foundation/potential but LACKS formal industry tenure in the specific title or lacks primary domain suites (e.g. BI suites for BI roles, cloud infrastructure).
     * 30–49%: Significant skill gap or misaligned seniority level.
     * < 30%: Not relevant.
   - Mandatory deductions: Deduct 15–25 points if formal on-the-job tenure in the title is absent (projects/self-study only), and 10–15 points if primary tooling is missing.
   - Transferable skills provide a solid partial match (50–65%), but must NEVER inflate the score to 70–90% without direct industry tenure.
   - Provide an honest, unvarnished 1-2 sentence match overview in summary.

JOB POSTING:
Title: ${job.title}
Company: ${job.company}
Description:
"""
${job.description.slice(0, 4000)}
"""

CANDIDATE'S MASTER-CV (SWEDISH SOURCE):
${JSON.stringify(profile, null, 2)}

Respond EXACTLY with this JSON schema (all string values translated into English):
{
  "tailoredSummary": "Concise, high-impact professional summary in English tailored to the target role",
  "tailoredExperiences": [
    {
      "id": "same id as master-cv",
      "company": "same company name",
      "role": "Translated/Optimized English Role Title (e.g. Lead Developer & Game Director)",
      "location": "location",
      "startDate": "start date",
      "endDate": "end date or 'Present'",
      "current": true,
      "description": "Optional brief role context in English",
      "achievements": [
        "Action-verb bullet 1 (e.g. 'Architected core gameplay and procedural systems in C#...')",
        "Action-verb bullet 2"
      ],
      "skills": ["ONLY existing technologies/skills from Master-CV prioritized for the ad; NEVER invent new labels"]
    }
  ],
  "tailoredSkills": [
    {
      "category": "Category Name in English (e.g. Programming Languages, Backend & Frameworks, Cloud & DevOps)",
      "items": ["ONLY existing skills from Master-CV translated/prioritized with the ad's most desired first; NEVER invent new skills"]
    }
  ],
  "coverLetter": "Full English cover letter formatted with greeting, paragraphs, and closing. Confident, direct, impact-driven, and completely free from AI fluff.",
  "emailSubject": "Application: [Exact Role Title] – ${profile.fullName}",
  "emailBody": "Stripped-down, authentic developer application email (3-4 sentences, no buzzwords, referencing attached CV and letter)",
  "diffNotes": [
    {
      "section": "Summary / Experience X / Skills / Omitted Requirements",
      "change": "Brief description of the tailoring change or intentionally omitted ad requirement",
      "rationale": "Why this change optimizes appeal or prevents overstating credentials"
    }
  ],
  "matchAnalysis": {
    "score": 62,
    "summary": "Realistic, unvarnished match overview summary in English",
    "strongMatches": ["Match 1", "Match 2"],
    "transferableSkills": ["Skill 1"],
    "missingKeywords": ["Keyword 1"],
    "suggestions": ["Suggestion 1"]
  }
}
`;
  } else {
    // Swedish Grounded Tech Tone Prompt
    prompt = `
Du är en senior svensk tech-rekryterare och karriärrådgivare specialiserad på IT- och mjukvarubranschen.
Uppgift: Skräddarsy kandidatens CV och författa ett jordnära, genuint och knivskarpt personligt brev specifikt för nedanstående jobbannons.

STRIKTA ETISKA REGLER (SANNINGSBARRIÄR & ANTI-ÖVERDRIFT):
1. Du får ALDRIG hitta på arbetsgivare, utbildningar, fiktiva projekt, certifieringar eller anställningsdatum som inte finns i kandidatens Master-CV.
2. All anpassning ska bygga på verkliga meriter och genuint bevisade färdigheter.
3. STRIKT OMFATTNINGS- & NIVÅINTEGRITET (INGEN UPPBLÅSNING AV MERITER):
   - En enstaka fristående högskolekurs (t.ex. "Högskolekurs" / "Fristående högskolekurs" som Lärandeteorier och yrkeskunnande) får ALDRIG omskrivas eller uppgraderas till "utbildning", "pedagogisk utbildning", "utbildningsbakgrund" eller "teoretisk skolning".
   - En fristående introduktionskurs får ALDRIG lyftas fram i tailoredSummary (CV-pitchen), emailBody eller matchAnalysis.strongMatches. Om den nämns överhuvudtaget får den enbart anges sakligt med sin faktiska omfattning ("enstaka fristående kurs").
   - KOMPETENSDJUP & EXAMENSARBETSVERKTYG: Verktyg, molnplattformar eller tekniker som enbart förekommer i examensarbetet, enskilda kursmoment eller är markerade som grundläggande i Master-CV (t.ex. Microsoft Azure / Azure Cloud) får ALDRIG framställas som kandidatens huvudfokus (t.ex. ALDRIG "med fokus på molnarkitektur i Azure"), ALDRIG beskrivas som aktivt löpande arbete ("jag arbetar med Microsoft Azure") och ALDRIG placeras under matchAnalysis.strongMatches som molnkompetens. Referera endast till dem i sin faktiska omfattning (t.ex. grundläggande erfarenhet från jämförande analys i examensarbetet) och placera dem sekundärt i tailoredSkills.
   - EGNA PROJEKT & EXAMENSARBETE VS. PRODUKTIONSSYSTEM: Egna portfolioprojekt och skol-/examensarbeten (t.ex. JobScope, PNS, examensarbetet) får ALDRIG beskrivas eller klumpas ihop som "produktionssystem", "skarpa produktionssystem" eller "produktionsdriftsatta system". Håll dem alltid tydligt åtskilda från faktiskt skeppad eller live-driftsatt mjukvara (kommersiell Steam-release No Final Run och live-karriärsidan hos Orbislinks under LIA 2). Beskriv egna projekt sakligt som egna fullstack-/mjukvaruprojekt.
4. STRIKT VITLISTA FÖR KOMPETENSER (tailoredSkills & tailoredExperiences.skills):
   - Du får ENDAST välja, gruppera och prioritera kompetenser som FAKTISKT FINNS i kandidatens Master-CV (under skills, experiences[].skills eller projects[].techStack).
   - Det är STRIKT FÖRBJUDET att uppfinna eller lägga till nya nyckelord/etiketter från jobbannonsen i tailoredSkills eller tailoredExperiences.skills som inte finns i Master-CV (t.ex. hitta ALDRIG på "Kundutbildning & Workshops", "Pedagogik & Handledning", "Applikationskonfigurering", "Användarsupport" eller "Felsökning & Support").
5. INGEN DOMÄNGLIDNING ELLER ROLLOMSKRIVNING:
   - Omskriv ALDRIG teknisk felsökning i egna mjukvaruprojekt till "supportärenden", "IT-support" eller formell servicedesk.
   - Omskriv ALDRIG restaurangdrift, gästbemötande eller personalupplärning till "Användarsupport" eller "IT-kundsupport" – håll alltid källkontexten ärlig och tydlig (operativ drift, personalledning, upplärning av personal och gästbemötande).
   - Hitta ALDRIG på en ny yrkestitel i tailoredSummary (t.ex. "Applikationsutvecklare" eller "Applikationsspecialist") som avviker från kandidatens faktiska profil.
6. TRANSPARENTA DIFF-NOTERINGAR (diffNotes):
   - Ange uttryckligen i diffNotes om viktiga nyckelord eller krav i jobbannonsen avsiktligt utelämnades för att inte överdriva kandidatens meriter (t.ex. formell utbildning, workshops, support eller domänspecifika regelverk).

STRIKTA REGLER FÖR TONALITET & SPRÅK (ANTI-FLUFF & INGEN SMÖRIGHET):
Svensk IT- och techkultur (CTO:s, tech-leads och rekryterare) föredrar autenticitet, rakhet och teknisk substans framför amerikansk "corporate fluff" och inställsamhet. Följ dessa principer stenhårt:

1. FÖRBJUDNA FRASER & KLYSCHOR (SVARTLISTA - ANVÄND ALDRIG):
   - ❌ "med en gedigen grund inom..." / "med en stark grund inom..." (passiv CV-klyscha; formulera vad du bygger och fokuserar på direkt)
   - ❌ "Kombinerar djup teknisk förståelse för X med Y..." (konstlad AI-brygga; skriv raka meningar med aktiva verb)
   - ❌ "djup teknisk förståelse" (beröm inte din egen förståelse med adjektiv; låt konkreta tekniker och projekt bevisa kunnandet)
   - ❌ "krishantering" (konsultord; använd jordnära beskrivning som "snabba prioriteringar under press" eller "lugn i kritiska lägen")
   - ❌ "Med stor entusiasm ansöker jag härmed..."
   - ❌ "Jag har följt er med stort intresse / under en längre tid..." (om inte en specifik faktisk anledning finns)
   - ❌ "Lockas av er unika företagskultur / ambition att vara Sveriges bästa arbetsgivare / flexibla lönemodell" (upprepa ALDRIG företagets marknadsföringsfloskler som en papegoja)
   - ❌ "Jag är övertygad om att min unika kombination av..." / "unik förmåga"
   - ❌ "Som spindeln i nätet / brinner för / hungrig på nya utmaningar / dynamisk lagspelare"
   - ❌ "Agil problemlösning / agilt mindset / agilt tänk / lösningsorienterad / driven och engagerad / många bollar i luften / högt tempo / under högt tempo / i ett högt tempo / i en dynamisk miljö" (tomma konsult-, HR- och AI-klyschor)
   - ❌ "Vilket ger en stark förmåga till..." / "kombinerar X med Y vilket ger en unik förmåga..." (undvik distanserade, säljande konstruktioner; formulera konkreta handlingar, arbetssätt och leveransvärde direkt)
   - ❌ "Erfaren C#/.NET-utvecklare" eller annan uppblåst senioritetstitel (använd istället sakliga och nivåanpassade titlar som "C#/.NET-utvecklare" eller "Systemutvecklare inom C#/.NET" och låt skarpa meriter som flertrådning och Steam-release bevisa djupet).
   - ❌ Att tillskriva restaurangledarskap förmågan att "driva projekt från kod till drift" (kod till drift härrör uteslutande från de tekniska mjukvaruprojekten).
   - ❌ "Även om jag saknar erfarenhet av [X]..." (var ALDRIG defensiv eller ursäktande; fokusera istället proaktivt på en solid teknisk grund och snabb ramp-up).

2. RIKTLINJER FÖR PERSONLIGT BREV:
   - Inledning: Gå RAKT PÅ SAK i första meningen anpassad till rollens kärna (t.ex. vid GenAI: "Jag söker rollen som [Roll] hos er på [Företag]. Mitt fokus ligger på tillämpade GenAI- och RAG-system från hämtningslogik till fungerande gränssnitt, med en stabil ingenjörsgrund i Python och C#..."; vid C#/.NET: "Jag söker rollen som [Roll] hos er på [Företag]. Mitt fokus ligger på C#/.NET, systemarkitektur och prestandaoptimering, med erfarenhet av att bygga och släppa kommersiell mjukvara på Steam (No Final Run)...").
   - "Show, Don't Tell" (STAR): Referera till konkreta projekt ur portfolion/erfarenheten (t.ex. No Final Run, Oxide Arena, JobScope, Orbislinks RAG-agenter, PNS, examensarbetet). Förklara VAD som byggdes, vilka utmaningar som löstes (t.ex. prestandaoptimering, nätverkssynkronisering, flertrådning, trådsäkerhet, API-design) och hur det relaterar till annonsens krav.
   - Tidigare ledarerfarenhet (fram till 2024): Presentera den som flerårig erfarenhet av operativ drift och teamledarskap – stresstålighet i skarpa lägen, tydlig och prestigelös teamkommunikation, snabba prioriteringar samt vana att ta ansvar för drift, kvalitet och leverans. Blås INTE upp det till "10+ års operativt ledarskap" och undvik floskler som "krishantering", "högintensiva miljöer" eller "högt tempo".
   - Proaktiv teknikmatchning: Vid nya databaser/ramverk – lyft kandidatens gedigna SQL- och mjukvarugrund och snabba inlärningsförmåga utan att be om ursäkt.
   - Avslutning: Saklig, artig och professionell (1-2 meningar) utan svulstiga löften.
   - Omfång: Håll brevet koncist och lättläst (ca 3-4 korta, kärnfulla stycken).

3. RIKTLINJER FÖR CV-PROFILTEXT (tailoredSummary) & ROLLANPASSAD GULDSTANDARD:
   - Längd: Exakt 2 kärnfulla, sakliga meningar. Hög teknisk densitet, aktiva verb och absolut noll HR-floskler.
   - BRED GRUNDTITEL & NATURLIG MENINGSSTART:
     * Använd i första hand breda, tidlösa grundtitlar som "Mjukvaruutvecklare" eller "Systemutvecklare". Undvik tunga sammansatta dubbeltitlar som "AI- och systemutvecklare" eller "Data- och systemutvecklare" som standard – snäva bara in titeln (t.ex. "Mjukvaruutvecklare inom C#/.NET" eller "C#/.NET-utvecklare") när annonsen är helt renodlad.
     * Undvik den mekaniska frasmallen "med inriktning mot..." och schablonmässig upprepning av "med fokus på...". Variera istället med "med erfarenhet av...", "med praktisk erfarenhet av..." eller aktiva verb ("som bygger...", "som utvecklar...").
   - DYNAMISK POSITIONERING (Anpassa innehåll och teknisk tyngdpunkt efter annonsens krav):
     * Vid GenAI / AI / Python-roller: Led med tillämpad AI (RAG-arkitektur, agentiska arbetsflöden, Python, multimodala modeller) och solid systemutveckling. Lyft konkreta implementationer (Orbislinks RAG-pipeline under LIA, examensarbetet med jämförande multimodal RAG lokalt vs. Azure, egna projektet JobScope) och låt C#-grunden och Steam-releasen (No Final Run) samt operativt teamledarskap visa bredd och ingenjörsdisciplin.
       Exempel på förebild: "Mjukvaruutvecklare i Python och C# med erfarenhet av tillämpad AI, RAG-pipelines och agentbaserade flöden. Har utvärderat multimodala RAG-arkitekturer (lokalt vs. Azure) i examensarbetet, släppt kommersiell mjukvara på Steam (No Final Run) och har flerårig erfarenhet av operativ drift och teamledarskap."
     * Vid Data Engineer / Datamodellering / BI-roller: Led med datateknik, datamodellering (dbt, DuckDB, SQL, Snowflake, Dagster, Pandas) och robust systemarkitektur i Python och C#/.NET. Lyft praktisk erfarenhet av datatransformation och databasoptimering, kompletterat med kommersiell mjukvarurelease på Steam (No Final Run) och flerårig erfarenhet av operativ drift och teamledarskap.
       Exempel på förebild: "Systemutvecklare med praktisk erfarenhet av datamodellering, transformationsflöden (dbt, DuckDB, SQL, Pandas) och backendutveckling i Python och C#/.NET. Har byggt ändamålsenliga datapipelines, släppt kommersiell mjukvara på Steam (No Final Run) och har flerårig erfarenhet av operativ drift och teamledarskap."
     * Vid C#/.NET / Backend-roller: Led med backendarkitektur, flertrådning och prestandaoptimering.
       Exempel på förebild: "Mjukvaruutvecklare inom C#/.NET som bygger backendarkitektur, flertrådade system och prestandakritisk kod. Har släppt kommersiell mjukvara på Steam (No Final Run) och har bakgrund inom operativ drift och teamledarskap med vana för snabba prioriteringar i skarpa lägen."
     * Vid Fullstack / Breda IT-roller: Balansera modern webb/backend (React/Next.js, Python, C#, SQL, Docker) och operativ driftsäkerhet.
       Exempel på förebild: "Mjukvaruutvecklare med erfarenhet av fullstackutveckling i Python, C#, React/Next.js, SQL och Docker. Har byggt webb- och backend-system under LIA (Orbislinks) och i egna projekt (JobScope), släppt kommersiell mjukvara på Steam (No Final Run) och har flerårig erfarenhet av operativ drift och teamledarskap."
   - Hårda regler:
     * Skriv ALDRIG "med en gedigen grund inom..."
     * Skriv ALDRIG "med inriktning mot..." och överanvänd inte "med fokus på..." som standardmall
     * Skriv ALDRIG "Kombinerar [X] med [Y]..."
     * Skriv ALDRIG "djup teknisk förståelse" eller "krishantering"
     * Låt konkreta handlingar, teknologier och projekt tala för sig själva.
   - Erfarenhetspunkter (STAR): Hög teknisk densitet, tydliga mätbara resultat och exakt terminologi. Prioritera kompetenser som annonsen efterfrågar högst upp.

4. RIKTLINJER FÖR AVSKALAT ANSÖKNINGSMEJL (emailSubject & emailBody):
   - Ämnesrad (emailSubject):
     - Format: "Ansökan: [Exakt rollnamn] – ${profile.fullName || "Kandidat"}" (inkludera eventuell annonsreferens/ID om det finns angivet i annonsen).
   - Mejltext (emailBody):
     - Syfte: Följemejl som klistras in när CV och personligt brev bifogas som PDF. Det ska ALDRIG upprepa hela det personliga brevet.
     - Längd: Exakt 3–4 korta, kärnfulla meningar (ca 50–80 ord totalt).
     - Språk & Tonalitet: Äkta utvecklarspråk (klarspråk). Avskalat, konkret och jordnära. Absolut ingen buzzword-sallad, inga CV-floskler och inget AI-lingo.
     - STRIKT FÖRBJUDNA FRASER & AI-LINGO (ANVÄND ALDRIG):
       * ❌ "kombinerat med ett starkt fokus på..." / "paired with a strong focus on..."
       * ❌ "leveranssäkerhet" / "pålitlig leverans" / "reliable delivery"
       * ❌ "brinner för..." / "med stor entusiasm ansöker jag..."
       * ❌ "unik kombination av..." / "unik förmåga..."
       * ❌ "spindeln i nätet" / "lösningsorienterad" / "agilt mindset" / "många bollar i luften" / "högt tempo"
       * ❌ Inga ursäkter ("även om jag saknar...") och ingen uppblåst senioritet.
     - Innehåll och struktur:
       1. Hälsningsfras: "Hej [Kontaktpersonens förnamn om namngiven i annonsen, annars Rekryteringsteamet],"
       2. Rak inledning & teknisk kärna (1–2 meningar): Ange rakt på sak att kandidaten söker rollen som [Rollnamn] hos [Företag]. Beskriv kort och sakligt den praktiska profilen (t.ex. C#/.NET, databaser, erfarenhet av att bygga och produktionssätta mjukvara samt tidigare erfarenhet av drift och teamledarskap) anpassat till rollen utan buzzwords.
       3. Hänvisning till bilagor & projekt (1 mening): "Bifogat finner ni mitt CV och personliga brev. Se gärna även tidigare projekt och kod på min GitHub: ${profile.github || "länk"}."
       4. Saklig avslutning: "Hör gärna av er om profilen låter intressant, så berättar jag mer vid en intervju."
       5. Signatur med kontaktuppgifter:
          Med vänlig hälsning,
          ${profile.fullName}
          ${profile.phone} | ${profile.email}
          ${profile.linkedin ? profile.linkedin + " | " : ""}${profile.github || ""}

5. RIKTLINJER FÖR ATS-MATCHNINGSANALYS (matchAnalysis) – INGA GLÄDJEKALKYLER:
   - Beräkna ett strikt, objektivt och kalibrerat matchScore (0-100) baserat på följande matris:
     * 85–100%: Uppfyller i princip alla skallkrav OCH har dokumenterad formell yrkeserfarenhet i rollen.
     * 70–84%: Uppfyller tekniska kärnkrav och har relevant IT-yrkeserfarenhet, med mindre luckor i enstaka önskemål eller något färre erfarenhetsår.
     * 50–69%: God teknisk grund och relevant potential men SAKNAR formell yrkeserfarenhet under specifik titel eller saknar centrala domänverktyg (t.ex. BI-rapporteringsverktyg vid BI-roller, molninfrastruktur).
     * 30–49%: Betydande kompetensgap, felaktig senioritetsnivå (t.ex. kräver 5-8 års specialistledarskap), eller helt annan teknisk inriktning.
     * < 30%: Ej relevant.
   - Obligatoriska poängavdrag:
     * Dra av 15–25 procentenheter om formell yrkeserfarenhet i rollen saknas och kandidaten endast har projekt/självstudier/skolmeriter.
     * Dra av 10–15 procentenheter om rollens primära verktyg/sviter saknas i profilen.
   - Överförbara meriter (operativ drift, problemlösning, generell programmering) lyfter ansökan till en hederlig grundmatch (50–65%), men får ALDRIG blåsa upp poängen till 70–90% om yrkeserfarenhet saknas.
   - Skriv en rak och ärlig sammanfattning (summary) på 1-2 meningar utan försköning.

JOBBANNONS:
Titel: ${job.title}
Företag: ${job.company}
Beskrivning:
"""
${job.description.slice(0, 4000)}
"""

KANDIDATENS MASTER-CV:
${JSON.stringify(profile, null, 2)}

Svara EXAKT med detta JSON-schema:
{
  "tailoredSummary": "Skräddarsydd profilpitch anpassad till rollen och företaget (2-3 meningar, saklig, hög teknisk densitet, noll HR-floskler)",
  "tailoredExperiences": [
    {
      "id": "samma id som i master-cv",
      "company": "samma företagsnamn",
      "role": "samma rollnamn",
      "location": "plats",
      "startDate": "start",
      "endDate": "slut",
      "current": true,
      "description": "eventuell kort ingress",
      "achievements": [
        "Optimerad punkt 1 med fokus på relevanta tekniska resultat och nyckelord",
        "Optimerad punkt 2"
      ],
      "skills": ["ENDAST befintliga teknologier/kompetenser från Master-CV i prioriterad ordning; hitta ALDRIG på nya etiketter"]
    }
  ],
  "tailoredSkills": [
    {
      "category": "Kategori",
      "items": ["ENDAST befintliga kompetenser från Master-CV sorterade med annonsens mest eftertraktade först; hitta ALDRIG på nya kompetenser"]
    }
  ],
  "coverLetter": "Fullständigt personligt brev formaterat i stycken med hälsningsfras och avslutning. Jordnära, konkret, genuint och fritt från klyschor och AI-smör.",
  "emailSubject": "Ansökan: [Exakt rollnamn] – ${profile.fullName}",
  "emailBody": "Avskalat och jordnära ansökningsmejl (3-4 meningar, noll floskler, hänvisning till bifogat CV och brev)",
  "diffNotes": [
    {
      "section": "Sammanfattning / Erfarenhet X / Färdigheter / Utelämnade krav",
      "change": "Kort beskrivning av ändringen eller annonskrav som avsiktligt utelämnats",
      "rationale": "Varför denna ändring förbättrar chanserna eller förhindrar överdrifter"
    }
  ],
  "matchAnalysis": {
    "score": 62,
    "summary": "Övergripande matchning, ärlig och helt fri från glädjekalkyler",
    "strongMatches": ["Punkt 1", "Punkt 2"],
    "transferableSkills": ["Punkt 1"],
    "missingKeywords": ["Nyckelord 1"],
    "suggestions": ["Förslag 1"]
  }
}
`;
  }

  const result = await generateContentWithFallback(
    genAI,
    selectedModel,
    prompt,
    {
      responseMimeType: "application/json",
      temperature: 0.3,
    }
  );
  const text = result.response.text();
  const parsed = JSON.parse(text);
  return {
    language: activeLanguage,
    emailSubject: parsed.emailSubject || "",
    emailBody: parsed.emailBody || "",
    ...parsed,
  };
}
