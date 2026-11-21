"""English business words callers in India say inside Telugu or Hindi sentences.

Source: services/voice/language-conv.md. The agent's industry is guessed from its type, name, description
and purpose.
shortcut: keyword guess, no industry field in the agent spec; add one to the spec if the guess misfires.
"""

import re

from voice.spec import AgentSpec

# industry: (keywords: whole words, plural allowed, or a stem ending in *; English terms to use)
INDUSTRIES: dict[str, tuple[list[str], str]] = {
    "banking": (
        ["bank", "loan", "emi", "financ*", "credit card", "insurance", "billing"],
        "account, balance, loan, EMI, interest, payment, transaction, statement, due date, refund, "
        "limit, OTP, KYC, insurance, transfer, amount, branch, card, processing fee, penalty, overdue, "
        "approval, verification, net banking",
    ),
    "real_estate": (
        ["real estate", "real_estate", "property", "properties", "flat", "plot", "apartment", "villa"],
        "property, flat, plot, site, location, budget, advance, booking, agreement, registration, rent, "
        "lease, owner, tenant, square feet, facing, amenities, site visit, resale, apartment, villa, "
        "bedroom, parking, floor, price, maintenance, availability, possession, carpet area, "
        "gated community",
    ),
    "medical": (
        [
            "clinic",
            "hospital",
            "doctor",
            "dental",
            "dentist",
            "medical",
            "patient",
            "health",
            "pharmac*",
            "diagnostic",
            "physio*",
        ],
        "appointment, doctor, checkup, report, scan, test, blood test, prescription, medicine, tablet, "
        "injection, emergency, surgery, insurance, consultation, discharge, follow-up, treatment, "
        "specialist, reception, X-ray, MRI, CT scan, vaccination",
    ),
    "education": (
        [
            "coaching",
            "institute",
            "course",
            "school",
            "college",
            "academy",
            "education",
            "tuition",
            "student",
        ],
        "course, batch, admission, fees, discount, demo, class, faculty, online, offline, placement, "
        "certificate, syllabus, exam, installment, registration, mock test, result, scholarship, "
        "eligibility, timings, hostel, internship",
    ),
    "automobile": (
        ["car", "dealership", "automobile", "vehicle", "showroom", "bike", "motor"],
        "model, variant, on-road price, mileage, test drive, booking, delivery, insurance, service, "
        "discount, exchange, finance, down payment, automatic, manual, accessories, warranty, petrol, "
        "diesel, electric, registration, loan, EMI, showroom, spare parts, offer",
    ),
    "interior": (
        ["interior", "construction", "renovation", "modular", "contractor", "architect*"],
        "design, interior, modular kitchen, wardrobe, ceiling, lighting, tiles, flooring, painting, "
        "furniture, material, budget, estimate, quotation, measurement, site visit, renovation, plywood, "
        "marble, granite, installation, project, work progress",
    ),
    "salon": (
        ["salon", "beauty", "parlour", "parlor", "spa", "makeup", "grooming"],
        "haircut, hair spa, facial, cleanup, styling, coloring, keratin, smoothening, package, "
        "appointment, service, offer, bridal, manicure, pedicure, makeup, massage, waxing, threading, "
        "skin care, booking",
    ),
    "gym": (
        ["gym", "fitness", "workout", "yoga", "crossfit"],
        "membership, trainer, workout, cardio, diet, protein, package, registration, renewal, "
        "personal training, trial, timings, batch, weight loss, fat loss, muscle gain, nutrition, yoga, "
        "zumba, monthly fee, annual membership",
    ),
    "jewellery": (
        ["jewel*", "gold", "diamond", "ornament"],
        "gold, silver, diamond, design, collection, weight, making charges, purity, hallmark, exchange, "
        "advance, bill, scheme, chain, ring, necklace, bangle, gold rate, carat, old gold, "
        "new collection, customization, repair, booking",
    ),
    "hotel": (
        ["hotel", "resort", "accommodation", "lodge", "homestay", "room"],
        "booking, check-in, check-out, room, AC, non-AC, availability, reception, breakfast, parking, "
        "family room, cancellation, reservation, suite, deluxe, room service, Wi-Fi, extra bed, advance, "
        "refund, tariff, complimentary",
    ),
    "restaurant": (
        ["restaurant", "food", "cafe", "catering", "menu", "dining", "biryani", "takeaway"],
        "menu, order, parcel, delivery, table, reservation, special, combo, buffet, veg, non-veg, spicy, "
        "bill, takeaway, catering, starter, main course, dessert, family dining, home delivery, "
        "online order, booking, offer",
    ),
    "travel": (
        ["travel*", "tour", "cab", "taxi", "flight", "ticket", "transport", "bus"],
        "booking, ticket, pickup, drop, location, route, timing, availability, package, driver, "
        "cancellation, refund, round trip, one way, fare, cab, flight, train, boarding, departure, "
        "arrival, luggage, seat, AC sleeper, tour package, confirmation",
    ),
    "recruitment": (
        ["recruit*", "hiring", "staffing", "vacanc*", "job", "hr"],
        "job, vacancy, opening, resume, interview, salary, package, experience, fresher, skills, "
        "qualification, joining, HR, shortlist, offer letter, notice period, work from home, full-time, "
        "part-time, shift, CTC, in-hand salary, background verification, onboarding",
    ),
}

# Customer-service words every business uses, added to the industry's own.
BUSINESS_TERMS = (
    "customer, service, support, team, manager, office, branch, contact number, mobile number, WhatsApp, "
    "form, document, details, complaint, request, confirmation, reminder, follow-up, registration, "
    "verification, cancellation, reschedule, appointment, booking, payment, invoice, receipt, quotation, "
    "offer, discount, package, plan"
)

EXAMPLES = {
    "te-IN": "మీ appointment confirm చేశాను అండి, details WhatsApp లో share చేస్తాను.",
    "hi-IN": "आपका appointment confirm कर दिया है जी, details WhatsApp पे share कर देंगे।",
}

ENGLISH_TERMS_RULE = (
    "Business words stay in English, written in English letters inside a natural {language} sentence, the "
    "way callers here say them, like “{example}”. Never translate these into pure {language} words nobody "
    "uses on a call: {terms}. The rest of the sentence stays natural spoken {language}; don't switch the "
    "whole reply to English. These are words to use, not facts about the business."
)


def _pattern(word: str) -> str:
    """A whole word (plural allowed), or a stem when it ends in *."""
    if word.endswith("*"):
        return rf"\b{re.escape(word[:-1])}\w*"
    return rf"\b{re.escape(word)}(?:s|es)?\b"


def industry(spec: AgentSpec) -> str | None:
    """The industry whose keywords the agent's own text matches most often; None if none match."""
    agent = spec.agent
    text = " ".join([agent.type, agent.name, agent.description, agent.purpose]).lower()
    hits = {
        name: sum(len(re.findall(_pattern(word), text)) for word in words)
        for name, (words, _) in INDUSTRIES.items()
    }
    best = max(hits, key=hits.get)
    return best if hits[best] else None


def english_terms_rule(spec: AgentSpec, language: str, language_name: str) -> str | None:
    """The rule for a Telugu or Hindi reply; None in English, where it says nothing new."""
    if language not in EXAMPLES:
        return None
    found = industry(spec)
    words = [*(INDUSTRIES[found][1].split(", ") if found else []), *BUSINESS_TERMS.split(", ")]
    terms = ", ".join(dict.fromkeys(words))  # the industry's first, without repeats
    return ENGLISH_TERMS_RULE.format(language=language_name, example=EXAMPLES[language], terms=terms)
