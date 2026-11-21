import type { AgentSpec } from "@voice/agent-config";

// Ready-made starting points on "Create agent". Choosing one fills in the agent type and a description
// the user edits before continuing. They state no prices, hours or policies: [bracketed] placeholders
// and neutral wording leave those for the builder to ask about.

export type AgentTemplate = {
  id: string;
  name: string;
  industry: string;
  /** What it does, in one line. */
  explanation: string;
  type: AgentSpec["agent"]["type"];
  /** The starting description, editable. */
  prompt: string;
};

export const AGENT_TEMPLATES: AgentTemplate[] = [
  {
    id: "real_estate_sales",
    name: "Real Estate Sales",
    industry: "Real estate",
    explanation:
      "Answers property enquiries, learns what buyers want and books site visits.",
    type: "real_estate",
    prompt:
      "We are [your business name], a real estate business in [your city]. The agent should answer calls from people interested in our properties, find out what they are looking for (area, type of property and budget), share details only from our property information, and book site visits with our sales team. It should hand the call to a person when the caller asks for one.",
  },
  {
    id: "customer_support",
    name: "Customer Support",
    industry: "Any business",
    explanation:
      "Answers common questions, checks on requests and logs complaints for your team.",
    type: "customer_support",
    prompt:
      "We are [your business name]. The agent should answer our customers' calls, help with common questions using our business information, check the status of a request when the caller gives their details, log complaints for our team, and hand the call to a person when it can't help.",
  },
  {
    id: "commercial_gas_enquiry",
    name: "Commercial Gas Enquiry",
    industry: "Energy and fuel",
    explanation:
      "Handles enquiries from businesses about commercial gas supply and new connections.",
    type: "sales",
    prompt:
      "We are [your business name], a commercial gas supplier in [your city]. The agent should answer enquiries from businesses such as restaurants, hotels and factories about gas cylinders, bulk supply and new connections, collect the caller's business name, location and expected monthly requirement, and pass the enquiry to our sales team. It should share only the prices and delivery terms we give it, and hand any call about a gas leak or safety risk straight to a person.",
  },
  {
    id: "appointment_booking",
    name: "Appointment Booking",
    industry: "Clinics and services",
    explanation: "Books, moves and cancels appointments, then confirms them.",
    type: "appointment_booking",
    prompt:
      "We are [your business name]. The agent should book, reschedule and cancel appointments for our callers, collect their name, phone number and preferred date and time, offer only times that are free, and confirm the booking before ending the call.",
  },
  {
    id: "education_admissions",
    name: "Education Admissions",
    industry: "Education",
    explanation:
      "Answers admission enquiries and records interested students for follow-up.",
    type: "lead_generation",
    prompt:
      "We are [your institution's name], offering [your courses]. The agent should answer admission enquiries about our courses, eligibility and the admission process using our information, collect the student's name, phone number and course of interest, and book a counselling call or campus visit with our admissions team.",
  },
  {
    id: "restaurant_reservation",
    name: "Restaurant Reservation",
    industry: "Restaurants",
    explanation:
      "Takes table bookings and answers questions about the restaurant.",
    type: "appointment_booking",
    prompt:
      "We are [your restaurant's name] in [your city]. The agent should take table reservations, collect the guest's name, phone number, date, time and number of guests, confirm the booking, and answer questions about the menu and the restaurant using our information.",
  },
  {
    id: "lead_qualification",
    name: "Lead Qualification",
    industry: "Sales",
    explanation:
      "Talks to new leads, asks your qualifying questions and books calls for the good ones.",
    type: "lead_generation",
    prompt:
      "We are [your business name], selling [your product or service]. The agent should talk to new leads, ask our qualifying questions, record the answers, and book a call with our sales team for leads that qualify. It should be polite to people who aren't interested and end those calls quickly.",
  },
  {
    id: "payment_reminder",
    name: "Payment Reminder",
    industry: "Finance and billing",
    explanation:
      "Reminds customers about payments due and records when they'll pay.",
    type: "custom",
    prompt:
      "We are [your business name]. The agent should call customers whose payment is due, remind them politely of the amount and due date from our records, record when they plan to pay, and hand over to our accounts team if the customer disputes the amount or asks for more time.",
  },
];
