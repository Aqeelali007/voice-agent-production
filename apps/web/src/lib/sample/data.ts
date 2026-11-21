// Sample data for the parts of the dashboard that have no backend yet (leads, campaigns, numbers,
// billing, developers, the assistant). Every screen that shows it carries <SampleBadge />.
// One typed module, so a real API can replace it later; figures come from ./derive.ts.

export type Tier = "Standard" | "Premium";
export type CallOutcome = "Qualified" | "No response";
export type Interest = "Hot" | "Warm" | "Cold";

/** What calls cost: credits per minute of talk time by voice tier. One credit is ₹1. */
export const TIERS: Record<Tier, { creditsPerMinute: number }> = {
  Standard: { creditsPerMinute: 6 },
  Premium: { creditsPerMinute: 9 },
};
export const RUPEES_PER_CREDIT = 1;
export const TAX_RATE = 0.18; // GST on credit packs

export const SAMPLE_WORKSPACE = {
  name: "Smile Care Dental Clinic",
  city: "Bengaluru",
};

export const SAMPLE_AGENT = {
  id: "emp_7Q2K9XMB",
  name: "Asha",
  role: "Clinic Receptionist",
  job: "Inbound" as const,
  status: "Ready" as const,
  unpublishedChanges: true,
  voiceCode: "IN-F-04",
  tier: "Standard" as Tier,
  language: "English (India)",
  alsoSpeaks: ["Hindi", "Kannada"],
  number: "+91 80 4718 2290",
};

export type SampleCall = {
  id: string;
  contact: string;
  phone: string;
  channel: "Phone";
  outcome: CallOutcome;
  talkSeconds: number;
  credits: number;
  daysAgo: number; // 0 is today
  time: string; // HH:MM, India time
  summary: string;
  captured: Record<string, string>;
};

export const SAMPLE_CALLS: SampleCall[] = [
  {
    id: "call_01HZ8Q",
    contact: "Priya Raman",
    phone: "+91 98450 21734",
    channel: "Phone",
    outcome: "Qualified",
    talkSeconds: 142,
    credits: 15,
    daysAgo: 0,
    time: "09:12",
    summary: "Wants a cleaning and check-up for herself this week.",
    captured: { Treatment: "Cleaning", "Preferred time": "Thu evening" },
  },
  {
    id: "call_01HZ9C",
    contact: "Arjun Mehta",
    phone: "+91 99001 48210",
    channel: "Phone",
    outcome: "No response",
    talkSeconds: 6,
    credits: 3,
    daysAgo: 0,
    time: "09:40",
    summary: "Line went quiet after the greeting.",
    captured: {},
  },
  {
    id: "call_01HZA4",
    contact: "Fatima Sheikh",
    phone: "+91 97411 30562",
    channel: "Phone",
    outcome: "Qualified",
    talkSeconds: 118,
    credits: 12,
    daysAgo: 0,
    time: "10:05",
    summary: "Toothache since Sunday; booked the first slot tomorrow.",
    captured: { Treatment: "Toothache", "Preferred time": "Tomorrow 10:00" },
  },
  {
    id: "call_01HZB1",
    contact: "Rahul Nair",
    phone: "+91 90080 77415",
    channel: "Phone",
    outcome: "No response",
    talkSeconds: 18,
    credits: 3,
    daysAgo: 0,
    time: "11:22",
    summary: "Asked to call back later, then hung up.",
    captured: {},
  },
  {
    id: "call_01HZC7",
    contact: "Meera Iyer",
    phone: "+91 98860 52903",
    channel: "Phone",
    outcome: "Qualified",
    talkSeconds: 150,
    credits: 17,
    daysAgo: 0,
    time: "12:48",
    summary: "Asked about braces for her son; wants a consultation.",
    captured: { Treatment: "Braces", "Preferred time": "Saturday morning" },
  },
  {
    id: "call_01HZD2",
    contact: "Vikram Rao",
    phone: "+91 96320 18847",
    channel: "Phone",
    outcome: "No response",
    talkSeconds: 5,
    credits: 3,
    daysAgo: 0,
    time: "14:03",
    summary: "Missed call; nobody spoke.",
    captured: {},
  },
  {
    id: "call_01HZE9",
    contact: "Ananya Das",
    phone: "+91 99860 64128",
    channel: "Phone",
    outcome: "Qualified",
    talkSeconds: 76,
    credits: 8,
    daysAgo: 0,
    time: "15:31",
    summary: "Wants teeth whitening; asked about the price first.",
    captured: { Treatment: "Whitening", "Preferred time": "Next week" },
  },
  {
    id: "call_01HZF5",
    contact: "Suresh Kumar",
    phone: "+91 94480 90316",
    channel: "Phone",
    outcome: "No response",
    talkSeconds: 20,
    credits: 3,
    daysAgo: 0,
    time: "16:57",
    summary: "Driving; said he would call again.",
    captured: {},
  },
];

export type SampleLead = {
  id: string;
  name: string;
  phone: string;
  interest: Interest;
  source: "Incoming call";
  pendingCallback: boolean;
  callIds: string[]; // oldest first
};

export const SAMPLE_LEADS: SampleLead[] = SAMPLE_CALLS.map((c, i) => ({
  id: `lead_${c.id.slice(5)}`,
  name: c.contact,
  phone: c.phone,
  interest:
    c.outcome === "Qualified" ? (i % 4 === 0 ? "Hot" : "Warm") : "Cold",
  source: "Incoming call",
  pendingCallback: c.outcome === "No response" && c.talkSeconds >= 15,
  callIds: [c.id],
}));

export type KnowledgeItem = {
  id: string;
  kind: "fact" | "rule";
  text: string;
  category: string;
};

export const SAMPLE_KNOWLEDGE: KnowledgeItem[] = [
  {
    id: "k1",
    kind: "fact",
    text: "We are open Monday to Saturday, 9 am to 7 pm.",
    category: "Hours",
  },
  {
    id: "k2",
    kind: "fact",
    text: "A check-up with cleaning costs ₹1,200.",
    category: "Prices",
  },
  {
    id: "k3",
    kind: "fact",
    text: "Parking is free in the basement of the building.",
    category: "Location",
  },
  {
    id: "k4",
    kind: "rule",
    text: "Never give a diagnosis; offer the earliest appointment instead.",
    category: "Safety",
  },
  {
    id: "k5",
    kind: "rule",
    text: "Severe pain or swelling goes to the on-call dentist right away.",
    category: "Hand-off",
  },
  {
    id: "k6",
    kind: "rule",
    text: "Confirm the caller's name and number before booking.",
    category: "Booking",
  },
];

export const SAMPLE_SCRIPT = {
  title: "Front desk script",
  greeting:
    "Hello, thank you for calling Smile Care Dental. This is Asha. How can I help you today?",
  steps: [
    {
      title: "Understand the reason",
      body: "Ask what brings them in: pain, a check-up, cleaning or a specific treatment.",
    },
    {
      title: "Check urgency",
      body: "If there is severe pain or swelling, offer today's emergency slot or hand off.",
    },
    {
      title: "Offer a slot",
      body: "Suggest the two nearest open times and let the caller pick one.",
    },
    {
      title: "Confirm and close",
      body: "Repeat the name, number and time, then say an SMS confirmation will follow.",
    },
  ],
};

export type SampleVoice = {
  code: string;
  name: string;
  gender: "Female" | "Male";
  languages: string[];
  tier: Tier;
  description: string;
  rating: number; // 1–5
};

const VOICE_ROWS: [string, string, "F" | "M", string, Tier, string, number][] = [
  ["IN-F-01", "Kavya", "F", "English, Hindi", "Standard", "Warm and steady", 4],
  ["IN-F-02", "Diya", "F", "English, Hindi", "Premium", "Bright and quick", 5],
  ["IN-F-03", "Lakshmi", "F", "Tamil, English", "Standard", "Calm and clear", 4],
  ["IN-F-04", "Anu", "F", "English, Kannada", "Standard", "Friendly front desk", 5],
  ["IN-F-05", "Sneha", "F", "Marathi, Hindi", "Premium", "Soft and patient", 4],
  ["IN-F-06", "Ritu", "F", "Hindi", "Standard", "Crisp and formal", 3],
  ["IN-F-07", "Nandini", "F", "Telugu, English", "Premium", "Gentle and reassuring", 5],
  ["IN-F-08", "Pooja", "F", "Gujarati, Hindi", "Standard", "Upbeat", 4],
  ["IN-F-09", "Aisha", "F", "English, Urdu", "Premium", "Polished and warm", 5],
  ["IN-F-10", "Meghna", "F", "Bengali, English", "Standard", "Even and natural", 4],
  ["IN-M-01", "Rohan", "M", "English, Hindi", "Standard", "Relaxed and friendly", 4],
  ["IN-M-02", "Karthik", "M", "Tamil, English", "Premium", "Deep and confident", 5],
  ["IN-M-03", "Arav", "M", "Hindi", "Standard", "Plain and direct", 3],
  ["IN-M-04", "Sameer", "M", "English, Urdu", "Premium", "Smooth and measured", 4],
  ["IN-M-05", "Vivek", "M", "Kannada, English", "Standard", "Easygoing", 4],
  ["IN-M-06", "Aditya", "M", "Marathi, Hindi", "Standard", "Clear and quick", 3],
  ["IN-M-07", "Harish", "M", "Telugu, English", "Premium", "Warm baritone", 5],
  ["IN-M-08", "Dev", "M", "English", "Standard", "Neutral and calm", 4],
  ["IN-M-09", "Imran", "M", "Hindi, Urdu", "Premium", "Rich and friendly", 4],
  ["IN-M-10", "Nikhil", "M", "Bengali, English", "Standard", "Light and lively", 3],
];

export const SAMPLE_VOICES: SampleVoice[] = VOICE_ROWS.map(
  ([code, name, g, languages, tier, description, rating]) => ({
    code,
    name,
    gender: g === "F" ? "Female" : "Male",
    languages: languages.split(", "),
    tier,
    description,
    rating,
  }),
);

export type SampleNumber = {
  number: string;
  kind: "Mobile" | "Landline";
  monthlyPrice: number; // ₹
};

// 30 mobile and 20 Bengaluru landline numbers, built from a fixed pattern so they never change.
export const SAMPLE_NUMBERS: SampleNumber[] = Array.from(
  { length: 50 },
  (_, i): SampleNumber => {
    const tail = String(1000 + ((i * 7919) % 9000)).padStart(4, "0");
    return i < 30
      ? {
          number: `+91 98${String(40 + (i % 10))}0 ${String(10 + i)}${tail.slice(0, 3)}`,
          kind: "Mobile",
          monthlyPrice: i % 10 === 0 ? 999 : 499,
        }
      : {
          number: `+91 80 4${String(100 + i)} ${tail}`,
          kind: "Landline",
          monthlyPrice: 299,
        };
  },
);

export const SAMPLE_CREDITS = {
  balance: 2,
  lowThreshold: 50,
  lastTopUp: { credits: 500, rupees: 500, daysAgo: 6 },
};

export type CreditPack = {
  id: string;
  credits: number;
  bonus: number;
  rupees: number;
};

export const SAMPLE_PACKS: CreditPack[] = [
  { id: "p500", credits: 500, bonus: 0, rupees: 500 },
  { id: "p1000", credits: 1000, bonus: 50, rupees: 1000 },
  { id: "p2500", credits: 2500, bonus: 200, rupees: 2500 },
  { id: "p5000", credits: 5000, bonus: 500, rupees: 5000 },
  { id: "p10000", credits: 10000, bonus: 1500, rupees: 10000 },
];
export const CUSTOM_TOPUP = { min: 200, max: 100000 }; // ₹

export const SAMPLE_INCOMING_SETUP = [
  { id: "number", title: "Get a phone number", done: false },
  { id: "who", title: "Choose who answers", done: true },
  { id: "hours", title: "Set opening hours", done: false },
];

export type Campaign = { id: string; name: string; contacts: number };
export const SAMPLE_CAMPAIGNS: Campaign[] = [];

export type LeadSource = { id: string; name: string };
export const SAMPLE_LEAD_SOURCES: LeadSource[] = [];

export type ApiKey = { id: string; name: string; prefix: string };
export const SAMPLE_DEVELOPERS = {
  baseUrl: "https://api.example.com/v1",
  apiKeys: [] as ApiKey[],
  webhooks: [] as { id: string; url: string }[],
};

export const SAMPLE_SUPPORT = {
  email: "support@example.com",
  phone: "+91 00000 00000", // obviously not a real number: there is no support line yet
  hours: "Mon–Sat, 9 am to 7 pm",
};

export const SAMPLE_ASSISTANT = {
  greeting:
    "Hi! I can help you set up your employees, read your results or find a setting.",
  suggestions: [
    {
      prompt: "How did calls go today?",
      reply:
        "Asha took 8 calls today. 4 callers were qualified and 4 did not respond. Conversations has the details.",
    },
    {
      prompt: "Why is my balance low?",
      reply:
        "You have 2 credits left, which is under a minute of talk. Add credits in Credits & billing to keep answering calls.",
    },
    {
      prompt: "How do I get a phone number?",
      reply:
        "Open Numbers & channels, pick a mobile or landline number, and press Next to connect it to an employee.",
    },
  ],
  fallback:
    "This is a preview, so I can only answer the suggested questions for now.",
};
