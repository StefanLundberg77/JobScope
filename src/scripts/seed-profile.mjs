/**
 * Database seeding script for JobScope.
 * Initializes default MasterProfile records and credentials using the LibSQL client directly.
 */

import { createClient } from "@libsql/client";
import fs from "node:fs";

const client = createClient({ url: "file:dev.db" });

const rawText = fs.existsSync("docs/cv_2page_master_content.md")
  ? fs.readFileSync("docs/cv_2page_master_content.md", "utf8")
  : "";

const profileData = {
  id: "default",
  fullName: "Stefan Lundberg",
  title: "Systemutvecklare & AI-utvecklare",
  email: "bjorn.stefan.lundberg@gmail.com",
  phone: "+46 709 550 666",
  location: "Göteborg",
  website: "https://slundberg.com",
  linkedin: "https://linkedin.com/in/stefan-lundberg-30055584",
  github: "https://github.com/StefanLundberg77",
  summary:
    "Kreativ och analytisk system- och AI-utvecklare med specialisering inom tillämpad AI (RAG och intelligenta agenter), Python, C#/.NET och objektorienterad systemarkitektur. Kombinerar tekniskt djup inom prestandaoptimering, API-integrationer och maskininlärningsflöden med flerårig erfarenhet av operativ drift, teamledarskap och snabba prioriteringar under press. Erfarenhet av att ta mjukvara hela vägen från arkitektur och kod till kommersiell release på Steam.",
  experiences: [
    {
      id: "exp-1",
      company: "Nordstern Studio (Northhack Media)",
      role: "Game Director & Utvecklare",
      location: "Göteborg",
      startDate: "2025-12",
      endDate: "",
      current: true,
      description:
        "Leder den kreativa visionen, speldesignen och den tekniska arkitekturen bakom debut-titeln \"No Final Run\", ett actionfyllt roguelite lanserat på Steam (fortsättning efter avslutad LIA).",
      achievements: [
        "Systemarkitektur & Spelmekanik: Utvecklade centrala spelsystem, procedurgenerering, vapenbalansering och fiende-AI i Unity och C#.",
        "Prestandaoptimering: Profilerade minnesallokering och render-loops för att säkerställa stabil framerate vid intensiva partikelflöden och stora objektmängder.",
        "Release & Versionering: Ansvarade för byggen, versionshantering och teknisk driftsättning via Steamworks inför och efter spelets release på Steam."
      ],
      skills: [
        "C#",
        "Unity Engine",
        "Systemarkitektur",
        "Procedurgenerering",
        "Prestandaoptimering",
        "Steamworks",
        "Git & Versionshantering"
      ]
    },
    {
      id: "exp-2",
      company: "Orbislinks",
      role: "LIA 2: Fullstack- & AI-utvecklare",
      location: "Göteborg",
      startDate: "2026-02",
      endDate: "2026-05",
      current: false,
      description:
        "Självständigt fullstack- och arkitekturansvar inom utvecklingen av bolagets internationella logistik- och e-handelsplattform, med fokus på reaktiva gränssnitt, asynkrona kösystem, RAG och API-integrationer.",
      achievements: [
        "Fullstack Karriärsida (Live) & Marknadsplats (React): Designade, byggde och driftsatte företagets officiella karriärsida end-to-end i skarp produktion (React, Flask, autentisering och databaslagring i MySQL). Byggde även frontend-vyer i React för säljare och köpare på företagets logistikmarknadsplats.",
        "Logistikarkitektur & Asynkrona AI-insikter: Utvecklade datamodeller och API-arkitektur för en distribuerad crowd-shipping-marknadsplats (kopplade samman säljare, speditörer och resenärer). Implementerade asynkron AI-analys av produktrecensioner via Celery-workers och LLM, samt Alembic-migrationer och logistikintegrationer (Sendcloud).",
        "RAG-Agent, Vektordatabas & DevOps: Implementerade en RAG-agent för flygplatsinformation med integrerad vektordatabas och embeddings. Utvecklade webscrapers för flygplatsportaler (Swedavia/SPANA) och konfigurerade containeriserade miljöer i Docker, Nginx och WSL2/Linux."
      ],
      skills: [
        "React",
        "JavaScript",
        "Python",
        "Flask",
        "MySQL",
        "RAG",
        "Vektordatabaser",
        "Celery",
        "RabbitMQ",
        "Docker",
        "Nginx",
        "Alembic",
        "Sendcloud API",
        "WSL2 / Linux",
        "Web Scraping"
      ]
    },
    {
      id: "exp-3",
      company: "Northhack Media (Oxide Arena)",
      role: "LIA 1: Spelutvecklare & C#-backend",
      location: "Göteborg",
      startDate: "2025-10",
      endDate: "2025-12",
      current: false,
      description:
        "Fokuserade på backend-programmering, flertrådning, nätverkssynkronisering och fysikoptimering för flerspelarspelet \"Oxide Arena\" i Unity och C#.",
      achievements: [
        "Nätverkssynk & Prediktion: Utvecklade klientside-prediktion (client prediction) och rörelseutjämning (smoothing) med acceleration och snapshots för att eliminera jitter.",
        "Trådsäkerhet: Implementerade trådsäkra mekanismer (locks och atomära operationer) för projektilpooler och spelvärldens tillstånd (world state).",
        "Livscykelarkitektur: Strukturerade om projektilsystemet med tick-loop och tvåstegs-cleanup för ökad stabilitet och minskade garbage collection-spikar."
      ],
      skills: [
        "C#",
        "Unity Engine",
        "Flertrådning",
        "Nätverkssynkronisering",
        "Client Prediction",
        "Fysik & Prestanda"
      ]
    },
    {
      id: "exp-4",
      company: "Stigbergets Restaurang AB, Nefertiti m.fl.",
      role: "Restaurang- & Barchef / Driftansvarig",
      location: "Göteborg",
      startDate: "2018",
      endDate: "2024",
      current: false,
      description:
        "Flerårig erfarenhet (2018–2024) av operativ drift och chefsroller med personalansvar (team upp till 20 medarbetare), schemaläggning, ekonomisk uppföljning och kvalitetsansvar.",
      achievements: [
        "Överförbara styrkor: Stresstålighet och prioritering under hård tidspress, tydlig teamkommunikation, konflikthantering och strukturerat kvalitetsarbete.",
        "Ledaransvar: Ledde team på upp till 20 personer med schemaläggning, budget, inventering och leverantörskontakter."
      ],
      skills: [
        "Ledarskap",
        "Snabba prioriteringar",
        "Teamledning",
        "Problemlösning under press",
        "Kvalitetsarbete"
      ]
    }
  ],
  education: [
    {
      id: "edu-1",
      school: "NBI / Handelsakademin, Göteborg",
      degree: "Yrkeshögskoleexamen (YH)",
      fieldOfStudy: "Objektorienterad programmering med AI",
      startDate: "2024",
      endDate: "2026",
      description:
        "Fördjupning inom C#, .NET, Python, systemarkitektur, databaser och tillämpad maskininlärning."
    },
    {
      id: "edu-2",
      school: "Göteborgs universitet",
      degree: "Fristående högskolekurs",
      fieldOfStudy: "Lärandeteorier och yrkeskunnande",
      startDate: "2021",
      endDate: "2021",
      description:
        "Grundläggande introduktionskurs i lärandeteorier (enstaka kurs, ej fullständig pedagogisk utbildning)."
    }
  ],
  skills: [
    {
      category: "Programmeringsspråk",
      items: [
        "C#",
        "Python",
        "SQL (MySQL, SQLite, SQL Server)",
        "TypeScript",
        "JavaScript",
        "HTML5",
        "CSS3"
      ]
    },
    {
      category: "Backend & Arkitektur",
      items: [
        ".NET Core",
        "ASP.NET Core",
        "Systemarkitektur",
        "FastAPI",
        "Flask",
        "React",
        "Next.js",
        "Unity Engine",
        "Entity Framework Core",
        "Dapper",
        "Alembic",
        "Celery",
        "RabbitMQ",
        "Node.js",
        "RESTful API Design"
      ]
    },
    {
      category: "AI & Data Science",
      items: [
        "RAG (Retrieval-Augmented Generation)",
        "PydanticAI",
        "LanceDB",
        "Scikit-learn",
        "Pandas",
        "DuckDB",
        "dbt",
        "dltHub"
      ]
    },
    {
      category: "Verktyg & DevOps",
      items: [
        "Docker",
        "CI/CD (GitHub Actions)",
        "Enhetstestning (Unit Testing)",
        "Microsoft Azure (grundläggande)",
        "Nginx",
        "WSL2 / Linux",
        "Git & GitHub",
        "Visual Studio",
        "VS Code",
        "DBeaver",
        "SSMS",
        "Azure Data Studio",
        "DataGrip",
        "phpMyAdmin",
        "Dagster",
        "Snowflake"
      ]
    },
    {
      category: "Ledarskap & Drift",
      items: [
        "Teamledarskap",
        "Operativ drift",
        "Prioritering under press",
        "Kris- & konflikthantering"
      ]
    }
  ],
  languages: [
    { language: "Svenska", proficiency: "Modersmål" },
    { language: "Engelska", proficiency: "Flytande" },
    { language: "Tyska", proficiency: "Grundläggande" }
  ],
  projects: [
    {
      name: "PNS – Kassaapplikation (Point of Sale)",
      description:
        "Modern kassaapplikation (webbaserat POS-system) optimerad för mobil och surfplatta (iOS & Android). Utvecklad med FastAPI (Python) på backend och Vanilla JavaScript på frontend. Snabb touch-användning med lokal datalagring via SQLite och ett responsivt realtidsgränssnitt.",
      link: "https://www.linkedin.com/in/stefan-lundberg-30055584/overlay/Project/85107334/treasury/?profileId=ACoAABHg9HABvho0vVX3UtkkMYOn5Nmn70wf4IU",
      techStack: [
        "Python",
        "FastAPI",
        "JavaScript",
        "SQLite",
        "REST API",
        "Touch UI / Mobile",
        "Fullstack"
      ]
    },
    {
      name: "Examensarbete: Multimodal RAG för Kassasystem",
      description:
        "En jämförande teknisk analys mellan lokal Open Source-arkitektur och Azure Cloud för bildbaserad produktregistrering i realtid via kamera (OPA 24). Utvärderade svarstider (latency), molndriftskostnader, feltolerans och dataintegritet.",
      link: "https://slundberg.com",
      techStack: [
        "Python",
        "Multimodal RAG",
        "Computer Vision",
        "Azure Cloud",
        "Open Source LLM",
        "Vektordatabaser"
      ]
    },
    {
      name: "JobScope (Plattform för Kravprofilsanalys & Job Tech)",
      description:
        "Fullstack-applikation för automatiserad bevakning och analys av IT-arbetsmarknaden via Arbetsförmedlingens öppna JobTech API. Byggde analysmotor för att extrahera kravprofiler, identifiera kompetensgap samt lokal SQLite/Prisma 7-arkitektur.",
      link: "https://github.com/StefanLundberg77/JobScope",
      techStack: [
        "Next.js 16",
        "React 19",
        "TypeScript",
        "Prisma 7",
        "SQLite",
        "Tailwind CSS",
        "Gemini API",
        "JobTech API"
      ]
    },
    {
      name: "No Final Run (Steam Release)",
      description:
        "Actionfyllt roguelite utvecklat i Unity och C#, släppt på Steam. Omfattar procedurgenerering, realtids-AI, vapensystem, minnesprofilering och Steamworks-integration.",
      link: "https://store.steampowered.com",
      techStack: [
        "C#",
        "Unity Engine",
        "Procedural Generation",
        "AI",
        "Steamworks API"
      ]
    }
  ],
  rawText
};

async function seed() {
  console.log("Seeding MasterProfile into dev.db...");
  const now = new Date().toISOString();

  await client.execute({
    sql: `INSERT INTO MasterProfile (
      id, fullName, email, phone, location, title, summary, website, linkedin, github,
      experiences, education, skills, languages, projects, rawText, createdAt, updatedAt
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    ) ON CONFLICT(id) DO UPDATE SET
      fullName=excluded.fullName,
      email=excluded.email,
      phone=excluded.phone,
      location=excluded.location,
      title=excluded.title,
      summary=excluded.summary,
      website=excluded.website,
      linkedin=excluded.linkedin,
      github=excluded.github,
      experiences=excluded.experiences,
      education=excluded.education,
      skills=excluded.skills,
      languages=excluded.languages,
      projects=excluded.projects,
      rawText=excluded.rawText,
      updatedAt=excluded.updatedAt`,
    args: [
      profileData.id,
      profileData.fullName,
      profileData.email,
      profileData.phone,
      profileData.location,
      profileData.title,
      profileData.summary,
      profileData.website,
      profileData.linkedin,
      profileData.github,
      JSON.stringify(profileData.experiences),
      JSON.stringify(profileData.education),
      JSON.stringify(profileData.skills),
      JSON.stringify(profileData.languages),
      JSON.stringify(profileData.projects),
      profileData.rawText,
      now,
      now
    ]
  });

  console.log("MasterProfile seeded successfully!");
}

seed().catch((err) => {
  console.error("Error seeding profile:", err);
  process.exit(1);
});
