/** Subject families that pick the motif set for a course's artwork. */
export type CourseFamily =
  | "math"
  | "science"
  | "health"
  | "computing"
  | "humanities"
  | "language"
  | "business"
  | "arts"
  | "other";

/** Checked in this order; the first family with a matching keyword wins. */
const KEYWORDS: Array<[CourseFamily, string[]]> = [
  ["math", [
    "math", "mathematics", "matematika", "kalkulus", "calculus", "aljabar", "algebra",
    "geometri", "geometry", "trigonometri", "trigonometry", "statistika", "statistics",
    "statistik", "probabilitas", "probability", "peluang", "diferensial", "differential",
    "integral", "matriks", "matrix", "diskrit", "discrete", "numerik", "numerical",
    "persamaan", "equation", "equations", "kombinatorika", "combinatorics", "logika", "logic",
  ]],
  ["science", [
    "sains", "science", "fisika", "physics", "kimia", "chemistry", "biologi", "biology",
    "astronomi", "astronomy", "geologi", "geology", "ekologi", "ecology", "genetika",
    "genetics", "mikrobiologi", "microbiology", "termodinamika", "thermodynamics",
    "mekanika", "mechanics", "optik", "optics", "elektromagnetik", "electromagnetism",
    "bumi", "lingkungan", "environment", "environmental", "botani", "botany", "zoologi",
    "zoology",
  ]],
  ["health", [
    "kesehatan", "health", "kedokteran", "medicine", "medical", "medis", "keperawatan",
    "nursing", "nurse", "gizi", "nutrition", "nutritional", "farmasi", "pharmacy",
    "farmakologi", "pharmacology", "anatomi", "anatomy", "fisiologi", "physiology",
    "patologi", "pathology", "epidemiologi", "epidemiology", "olahraga", "sport", "sports",
    "kebidanan", "midwifery", "kesehatan masyarakat", "public health", "gigi", "dentistry",
    "dental", "klinik", "clinical", "psikiatri", "psychiatry",
  ]],
  ["computing", [
    "informatika", "informatics", "komputer", "computer", "computing", "pemrograman",
    "programming", "algoritma", "algorithm", "algorithms", "basis data", "database",
    "databases", "jaringan", "network", "networks", "networking", "sistem operasi",
    "operating system", "struktur data", "data structure", "data structures", "web",
    "kecerdasan buatan", "artificial intelligence", "ai", "pembelajaran mesin",
    "machine learning", "keamanan siber", "cybersecurity", "rekayasa perangkat lunak",
    "software", "sistem informasi", "information system", "information systems", "compiler",
    "kompilator", "iot", "coding", "kode", "teknologi informasi",
    "information technology",
  ]],
  ["humanities", [
    "sejarah", "history", "filsafat", "philosophy", "sastra", "literature", "agama",
    "religion", "religious", "etika", "ethics", "antropologi", "anthropology", "arkeologi",
    "archaeology", "archeology", "budaya", "culture", "cultural", "kewarganegaraan",
    "civics", "pancasila", "pendidikan", "education", "teologi", "theology", "pustaka", "perpustakaan",
  ]],
  ["language", [
    "bahasa", "language", "languages", "inggris", "english", "jerman", "german", "jepang",
    "japanese", "mandarin", "chinese", "arab", "arabic", "prancis", "french", "korea",
    "korean", "spanyol", "spanish", "linguistik", "linguistics", "retorika", "rhetoric",
    "terjemahan", "translation", "menulis", "writing", "membaca", "reading", "toefl",
    "ielts", "toeic", "pidato", "speaking", "grammar", "tata bahasa",
  ]],
  ["business", [
    "ekonomi", "economics", "economy", "manajemen", "management", "akuntansi", "accounting",
    "bisnis", "business", "keuangan", "finance", "financial", "pemasaran", "marketing",
    "psikologi", "psychology", "sosiologi", "sociology", "hukum", "law", "legal", "politik",
    "politics", "political", "sosial", "social", "pemerintahan", "government", "komunikasi",
    "communication", "kewirausahaan", "entrepreneurship", "perpajakan", "tax", "audit",
    "perbankan", "banking", "investasi", "investment", "logistik", "logistics", "ekspor",
    "export", "perdagangan", "trade",
  ]],
  ["arts", [
    "seni", "art", "arts", "desain", "design", "musik", "music", "tari", "dance",
    "fotografi", "photography", "film", "drama", "teater", "theatre", "theater", "rupa",
    "ilustrasi", "illustration", "arsitektur", "architecture", "architectural", "kriya",
    "craft", "crafts", "animasi", "animation", "sinematografi", "cinematography", "kreatif",
    "creative", "lukis", "painting", "patung", "sculpture", "kerajinan",
  ]],
];

/** Lowercases, strips accents, and reduces the name to space-separated word tokens. */
export function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Picks the subject family from the course name, then from Moodle's category.
 * Keywords match whole words only, so "ai" does not hit "bahasa".
 */
export function courseFamily(name: string, category?: string | null): CourseFamily {
  for (const text of [name, category ?? ""]) {
    const padded = ` ${normalizeName(text)} `;
    if (padded.trim() === "") continue;
    for (const [family, words] of KEYWORDS) {
      if (words.some((w) => padded.includes(` ${w} `))) return family;
    }
  }
  return "other";
}
