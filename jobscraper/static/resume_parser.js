// Resume -> profile, entirely in the browser. No AI, no API keys, and the
// resume never leaves the user's device: text comes out of the PDF with pdf.js,
// then skills, roles, cities and years of experience are found with
// dictionaries and patterns. Users fix anything it misses in the sidebar.

const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

// ------------------------------------------------------------------ text

export async function extractText(file) {
  if (!file.name.toLowerCase().endsWith(".pdf")) return file.text();
  const pdfjs = await import(PDFJS);
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    pages.push(content.items.map((it) => it.str + (it.hasEOL ? "\n" : " ")).join(""));
  }
  return pages.join("\n");
}

// Same normalization as public.norm_terms() in the database, so a skill found
// here is matched the same way in job postings: lowercase, everything except
// letters, digits, + # and in-word dots becomes a space.
export function normTerms(text) {
  return " " + (text || "").toLowerCase()
    .replace(/[^a-z0-9+#.]+/g, " ")
    .replace(/(^| )\.+|\.+( |$)/g, "$1 $2")
    .replace(/ +/g, " ").trim() + " ";
}

function count(hay, term) {
  const needle = normTerms(term);
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length - 1)) n++;
  return n;
}

// ------------------------------------------------------------------ dictionaries

// Canonical skill -> spelling variants. Variants are saved as separate skills
// with the same weight, because postings are matched word for word.
const SKILLS = {
  // languages
  java: [], python: [], javascript: ["js"], typescript: ["ts"], "c++": ["cpp"], "c#": [], c: [],
  go: ["golang"], rust: [], kotlin: [], swift: [], scala: [], ruby: [], php: [], r: [], perl: [],
  dart: [], "objective-c": [], matlab: [], bash: ["shell scripting"], powershell: [], sql: [],
  plsql: ["pl/sql"], "t-sql": ["tsql"], groovy: [], elixir: [], haskell: [], lua: [],
  // web / frontend
  react: ["react.js", "reactjs"], angular: ["angularjs"], vue: ["vue.js", "vuejs"], svelte: [],
  "next.js": ["nextjs"], "nuxt.js": ["nuxt"], redux: [], html: ["html5"], css: ["css3"],
  sass: ["scss"], tailwind: ["tailwindcss"], bootstrap: [], jquery: [], webpack: [], vite: [],
  "react native": [], flutter: [], ionic: [], graphql: [], "rest api": ["restful", "rest apis"],
  rest: [], soap: [], websockets: ["websocket"], "web components": [],
  // backend frameworks
  "node.js": ["nodejs", "node"], express: ["express.js", "expressjs"], nestjs: ["nest.js"],
  "spring boot": ["springboot"], spring: ["spring framework"], hibernate: [], jpa: [],
  django: [], flask: [], fastapi: [], rails: ["ruby on rails"], laravel: [], symfony: [],
  ".net": ["dotnet", "asp.net", ".net core"], "entity framework": [], gin: [],
  microservices: ["microservice"], grpc: [], kafka: ["apache kafka"], rabbitmq: [],
  activemq: [], celery: [], "event-driven": ["event driven"],
  // data stores
  mysql: [], postgresql: ["postgres"], oracle: [], "sql server": ["mssql"], sqlite: [],
  mongodb: ["mongo"], redis: [], cassandra: [], dynamodb: [], elasticsearch: ["elastic search"],
  opensearch: [], neo4j: [], couchbase: [], firestore: [], firebase: [], supabase: [],
  snowflake: [], bigquery: [], redshift: [], databricks: [], nosql: [], "data modeling": ["data modelling"],
  // data / ml
  "apache spark": ["spark", "pyspark"], hadoop: [], hive: [], airflow: ["apache airflow"],
  dbt: [], etl: ["elt"], "data pipeline": ["data pipelines"], "data engineering": [],
  "data warehouse": ["data warehousing"], "data lake": ["lakehouse"], pandas: [], numpy: [],
  "scikit-learn": ["sklearn"], tensorflow: [], pytorch: [], keras: [], "machine learning": ["ml"],
  "deep learning": [], nlp: ["natural language processing"], "computer vision": [], llm: ["llms"],
  "generative ai": ["genai"], langchain: [], "prompt engineering": [], "data analysis": ["data analytics"],
  statistics: [], tableau: [], "power bi": ["powerbi"], looker: [], excel: [], "a/b testing": [],
  flink: ["apache flink"],
  // cloud / devops
  aws: ["amazon web services"], ec2: [], s3: [], lambda: ["aws lambda"], ecs: [], eks: [],
  cloudformation: [], azure: ["microsoft azure"], gcp: ["google cloud", "google cloud platform"],
  "cloud functions": [], "cloud run": [], docker: [], kubernetes: ["k8s"], helm: [], terraform: [],
  ansible: [], jenkins: [], "github actions": [], "gitlab ci": [], "ci/cd": ["cicd"], devops: [],
  linux: ["unix"], nginx: [], prometheus: [], grafana: [], datadog: [], splunk: [], "new relic": [],
  openshift: [], serverless: [], sre: ["site reliability"], observability: [],
  // practices / tools
  git: ["github", "gitlab", "bitbucket"], jira: [], agile: ["scrum"], tdd: [], junit: [],
  mockito: [], jest: [], cypress: [], selenium: [], playwright: [], pytest: [], "unit testing": [],
  "system design": [], "distributed systems": [], "design patterns": [], oop: [],
  "data structures": [], algorithms: [], security: [], oauth: [], jwt: [], "api gateway": [],
  maven: [], gradle: [], npm: [], postman: [], swagger: ["openapi"],
  // mobile / other
  android: [], ios: [], "embedded systems": [], iot: [], blockchain: [], solidity: [],
  salesforce: [], sap: [], servicenow: [], figma: [], "ui/ux": ["ux design", "ui design"],
};
const AMBIGUOUS = new Set(["c", "r", "go"]);

const SENIORITY = ["senior", "sr", "junior", "jr", "lead", "principal", "staff", "associate",
  "intern", "trainee", "head", "chief", "i", "ii", "iii", "iv", "1", "2", "3"];

const ROLES = [
  "software engineer", "software developer", "software development engineer", "sde",
  "backend engineer", "backend developer", "back end developer", "frontend engineer",
  "frontend developer", "front end developer", "full stack engineer", "full stack developer",
  "fullstack developer", "web developer", "java developer", "python developer",
  "node.js developer", "react developer", ".net developer", "mobile developer",
  "android developer", "ios developer", "data engineer", "data scientist", "data analyst",
  "business analyst", "machine learning engineer", "ml engineer", "ai engineer",
  "devops engineer", "site reliability engineer", "cloud engineer", "platform engineer",
  "qa engineer", "test engineer", "sdet", "automation engineer", "security engineer",
  "database administrator", "systems engineer", "solutions architect", "product manager",
  "project manager", "engineering manager", "technical lead", "ui developer", "ux designer",
  "bi developer", "etl developer", "big data engineer", "embedded engineer", "network engineer",
];

// Which role to suggest when the resume names none, by the skills it has.
const ROLE_BY_SKILL = [
  [["data engineering", "etl", "apache spark", "airflow", "data pipeline", "bigquery", "snowflake"], "Data Engineer"],
  [["machine learning", "deep learning", "pytorch", "tensorflow", "scikit-learn"], "Machine Learning Engineer"],
  [["tableau", "power bi", "data analysis", "excel", "statistics"], "Data Analyst"],
  [["kubernetes", "terraform", "docker", "ci/cd", "jenkins", "ansible"], "DevOps Engineer"],
  [["react", "angular", "vue", "html", "css"], "Frontend Developer"],
  [["android", "ios", "flutter", "react native", "kotlin", "swift"], "Mobile Developer"],
  [["java", "spring boot", "node.js", "python", "django", "microservices", "go"], "Backend Engineer"],
];

// City -> [country, ISO code]. Matched case-insensitively anywhere in the text;
// the earliest one (usually the contact line) is taken as home.
const CITIES = {
  hyderabad: ["India", "IN"], bengaluru: ["India", "IN"], bangalore: ["India", "IN"],
  chennai: ["India", "IN"], pune: ["India", "IN"], mumbai: ["India", "IN"], "navi mumbai": ["India", "IN"],
  delhi: ["India", "IN"], "new delhi": ["India", "IN"], gurgaon: ["India", "IN"], gurugram: ["India", "IN"],
  noida: ["India", "IN"], kolkata: ["India", "IN"], ahmedabad: ["India", "IN"], kochi: ["India", "IN"],
  coimbatore: ["India", "IN"], jaipur: ["India", "IN"], indore: ["India", "IN"], chandigarh: ["India", "IN"],
  thiruvananthapuram: ["India", "IN"], trivandrum: ["India", "IN"], vizag: ["India", "IN"],
  visakhapatnam: ["India", "IN"], vijayawada: ["India", "IN"], mysore: ["India", "IN"], nagpur: ["India", "IN"],
  bhubaneswar: ["India", "IN"], lucknow: ["India", "IN"], warangal: ["India", "IN"],
  "new york": ["United States", "US"], "san francisco": ["United States", "US"], seattle: ["United States", "US"],
  austin: ["United States", "US"], boston: ["United States", "US"], chicago: ["United States", "US"],
  "los angeles": ["United States", "US"], "san jose": ["United States", "US"], dallas: ["United States", "US"],
  atlanta: ["United States", "US"], denver: ["United States", "US"], "new jersey": ["United States", "US"],
  toronto: ["Canada", "CA"], vancouver: ["Canada", "CA"], montreal: ["Canada", "CA"],
  london: ["United Kingdom", "GB"], manchester: ["United Kingdom", "GB"], edinburgh: ["United Kingdom", "GB"],
  dublin: ["Ireland", "IE"], berlin: ["Germany", "DE"], munich: ["Germany", "DE"], amsterdam: ["Netherlands", "NL"],
  paris: ["France", "FR"], madrid: ["Spain", "ES"], barcelona: ["Spain", "ES"], lisbon: ["Portugal", "PT"],
  stockholm: ["Sweden", "SE"], zurich: ["Switzerland", "CH"], warsaw: ["Poland", "PL"],
  singapore: ["Singapore", "SG"], dubai: ["United Arab Emirates", "AE"], "abu dhabi": ["United Arab Emirates", "AE"],
  sydney: ["Australia", "AU"], melbourne: ["Australia", "AU"], tokyo: ["Japan", "JP"],
  "kuala lumpur": ["Malaysia", "MY"], manila: ["Philippines", "PH"], jakarta: ["Indonesia", "ID"],
  "tel aviv": ["Israel", "IL"], "sao paulo": ["Brazil", "BR"], "mexico city": ["Mexico", "MX"],
  karachi: ["Pakistan", "PK"], lahore: ["Pakistan", "PK"], dhaka: ["Bangladesh", "BD"], colombo: ["Sri Lanka", "LK"],
};

// Words a remote posting might use for a region that includes the candidate.
const REGIONS = {
  IN: ["india", "apac", "asia"], SG: ["singapore", "apac", "asia"], MY: ["malaysia", "apac", "asia"],
  PH: ["philippines", "apac", "asia"], ID: ["indonesia", "apac", "asia"], JP: ["japan", "apac", "asia"],
  PK: ["pakistan", "asia"], BD: ["bangladesh", "asia"], LK: ["sri lanka", "asia"],
  AU: ["australia", "apac"], US: ["usa", "us", "united states", "north america", "americas"],
  CA: ["canada", "north america", "americas"], GB: ["uk", "united kingdom", "europe", "emea"],
  IE: ["ireland", "europe", "emea"], DE: ["germany", "europe", "emea"], NL: ["netherlands", "europe", "emea"],
  FR: ["france", "europe", "emea"], ES: ["spain", "europe", "emea"], PT: ["portugal", "europe", "emea"],
  SE: ["sweden", "europe", "emea"], CH: ["switzerland", "europe", "emea"], PL: ["poland", "europe", "emea"],
  AE: ["uae", "middle east", "emea"], IL: ["israel", "emea"], BR: ["brazil", "latam", "americas"],
  MX: ["mexico", "latam", "americas"],
};

// ------------------------------------------------------------------ extraction

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec";
const MONTH_INDEX = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
const RANGE_RE = new RegExp(
  `(?:(${MONTHS})[a-z]*\\.?\\s*['’]?\\s*)?((?:19|20)\\d{2})\\s*(?:-|–|—|to|till)\\s*` +
  `(?:(?:(${MONTHS})[a-z]*\\.?\\s*['’]?\\s*)?((?:19|20)\\d{2})|(present|current|now|till date|date|ongoing))`, "gi");
const EDUCATION = /universit|college|institute|school|b\.?\s?tech|b\.?\s?e\b|bachelor|master|m\.?\s?tech|mba|degree|cgpa|gpa|\bssc\b|\bhsc\b|intermediate/i;

function yearsOfExperience(text) {
  const stated = [...text.matchAll(/(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)\s*(?:of\s+)?(?:professional\s+|industry\s+|work\s+|total\s+|it\s+)?experience/gi)]
    .map((m) => parseFloat(m[1])).filter((y) => y > 0 && y < 45);
  if (stated.length) return Math.max(...stated);

  // Otherwise add up job date ranges (overlaps counted once), skipping education.
  const now = new Date();
  const spans = [];
  for (const m of text.matchAll(RANGE_RE)) {
    const before = text.slice(Math.max(0, m.index - 160), m.index);
    if (EDUCATION.test(before) || EDUCATION.test(m[0])) continue;
    const start = +m[2] * 12 + (m[1] ? MONTH_INDEX[m[1].toLowerCase()] : 0);
    const end = m[5] ? now.getFullYear() * 12 + now.getMonth()
      : +m[4] * 12 + (m[3] ? MONTH_INDEX[m[3].toLowerCase()] : 11);
    if (end > start && end - start < 40 * 12) spans.push([start, end]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  let months = 0, cur = null;
  for (const [s, e] of spans) {
    if (!cur || s > cur[1]) { if (cur) months += cur[1] - cur[0]; cur = [s, e]; }
    else cur[1] = Math.max(cur[1], e);
  }
  if (cur) months += cur[1] - cur[0];
  return months ? Math.round(months / 12 * 10) / 10 : null;
}

function guessName(text) {
  const lines = text.split(/\n/).map((l) => l.trim()).filter(Boolean).slice(0, 8);
  for (const line of lines) {
    const clean = line.replace(/[|•·,].*$/, "").trim();
    const words = clean.split(/\s+/);
    if (words.length >= 2 && words.length <= 4 && clean.length <= 40 &&
        words.every((w) => /^[A-Za-z][A-Za-z.'-]*$/.test(w)) &&
        !/resume|curriculum|vitae|profile|summary|engineer|developer/i.test(clean)) {
      return words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(" ");
    }
  }
  return null;
}

const titleCase = (s) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase())
  .replace(/\bSde\b/, "SDE").replace(/\bSdet\b/, "SDET").replace(/\bQa\b/, "QA").replace(/\bUi\b/, "UI")
  .replace(/\bUx\b/, "UX").replace(/\bBi\b/, "BI").replace(/\bEtl\b/, "ETL").replace(/\bIos\b/, "iOS")
  .replace(/\bMl\b/, "ML").replace(/\bAi\b/, "AI").replace(/\.Net\b/, ".NET").replace(/\bNode\.Js\b/, "Node.js");

// ------------------------------------------------------------------ main

/** Build a profile in the same shape the applicant table stores. */
export function parseResume(text) {
  const hay = normTerms(text);

  // Skills: weight by how often the resume mentions them.
  const found = [];
  for (const [skill, variants] of Object.entries(SKILLS)) {
    // "c", "r", "go" count only when written like an item in a skills list
    // ("Go, Rust" / "C | C++"); otherwise only their variants ("golang") count.
    const ambiguous = AMBIGUOUS.has(skill) &&
      !new RegExp(`(^|[,|/•:]\\s*)${skill}\\s*([,|/•]|$)`, "im").test(text);
    const terms = ambiguous ? variants : [skill, ...variants];
    const n = terms.reduce((t, term) => t + count(hay, term), 0);
    if (n) found.push({ skill, variants, n });
  }
  found.sort((a, b) => b.n - a.n || a.skill.localeCompare(b.skill));
  const top = found.slice(0, 30);
  const skills = {};
  top.forEach((s, i) => {
    const w = s.n >= 3 || i < Math.ceil(top.length * 0.25) ? 3 : i < Math.ceil(top.length * 0.6) ? 2 : 1;
    skills[s.skill] = w;
    for (const v of s.variants) if (v.length > 2 || /[+#.]/.test(v)) skills[v] = w;
  });

  // Roles: titles the resume uses, most mentioned first, without seniority words.
  const roleCounts = ROLES.map((r) => [r, count(hay, r)]).filter(([, n]) => n);
  roleCounts.sort((a, b) => b[1] - a[1]);
  let roles = [...new Set(roleCounts.map(([r]) => titleCase(r)))].slice(0, 4);
  if (!roles.length) {
    const hit = ROLE_BY_SKILL.find(([keys]) => keys.some((k) => skills[k]));
    roles = [hit ? hit[1] : "Software Engineer"];
  }
  if (roles.length < 3) {
    for (const [keys, role] of ROLE_BY_SKILL) {
      if (roles.length >= 3) break;
      if (!roles.includes(role) && keys.filter((k) => skills[k]).length >= 3) roles.push(role);
    }
  }
  const titleWords = new Set();
  for (const r of roles) for (const w of r.toLowerCase().split(/\s+/)) {
    if (!SENIORITY.includes(w) && w.length > 1) titleWords.add(w);
  }
  ["engineer", "developer"].forEach((w) => titleWords.add(w));

  // Location: the earliest city mentioned.
  let home = null;
  for (const [city, [country, code]] of Object.entries(CITIES)) {
    const at = hay.indexOf(normTerms(city));
    if (at !== -1 && (!home || at < home.at)) home = { at, city, country, code };
  }
  const locations = home ? [{ city: titleCase(home.city), country: home.country, country_code: home.code }] : [];
  const regions = ["worldwide", "anywhere", "global", ...(home ? REGIONS[home.code] || [home.country.toLowerCase()] : [])];

  const years = yearsOfExperience(text);
  const topSkills = top.slice(0, 4).map((s) => s.skill);
  const totalWeight = Object.values(skills).reduce((a, b) => a + b, 0);

  return {
    name: guessName(text),
    headline: [years != null ? `${years} yrs` : null, roles[0], topSkills.join(", ")].filter(Boolean).join(" · "),
    years_experience: years,
    target_roles: roles,
    locations,
    open_to_remote: true,
    remote_allowed_regions: [...new Set(regions)],
    skills,
    title_include: [...titleWords],
    max_years_required: years != null ? Math.round(years) + 1 : null,
    min_score: Math.max(2, Math.min(5, Math.round(totalWeight / 12))),
  };
}
