from tests.fakes import SPEC
from voice.context import build_system_prompt
from voice.vocabulary import BUSINESS_TERMS, INDUSTRIES, english_terms_rule, industry


def agent(**fields):
    return SPEC.model_copy(update={"agent": SPEC.agent.model_copy(update=fields)})


def prompt(spec, language):
    return build_system_prompt(spec, [], spec.node("intent"), {}, language)


def test_the_industry_is_guessed_from_the_agents_own_words():
    dental = agent(
        type="receptionist", name="Smile Dental", description="A dental clinic.", purpose="Book visits."
    )
    assert industry(dental) == "medical"
    assert industry(
        agent(type="real_estate", name="Homes", description="We sell.", purpose="Qualify buyers.")
    ) == ("real_estate")


def test_keywords_match_at_a_word_start_only():
    # "car" must not match "care", "cards" or "scarf"
    spec = agent(
        type="custom", name="Care line", description="Customer care for scarf orders.", purpose="Help."
    )
    assert industry(spec) is None


def test_an_unmatched_business_gets_common_business_words():
    spec = agent(type="custom", name="Helpline", description="General help.", purpose="Answer questions.")
    rule = english_terms_rule(spec, "te-IN", "Telugu")
    assert BUSINESS_TERMS in rule


def test_telugu_and_hindi_replies_get_the_industry_words_in_how_you_talk():
    dental = agent(
        type="receptionist", name="Smile Dental", description="A dental clinic.", purpose="Book visits."
    )
    medical = INDUSTRIES["medical"][1]
    for language in ("te-IN", "hi-IN"):
        text = prompt(dental, language)
        talk = text[text.index("## How you talk") : text.index("## Business facts")]
        assert medical in talk
        assert "don't switch the whole reply to English" in talk


def test_english_replies_get_no_such_rule():
    assert english_terms_rule(SPEC, "en-IN", "Indian English") is None
    assert "Business words stay in English" not in prompt(SPEC, "en-IN")


def test_a_call_gets_spoken_examples_only_for_its_own_language():
    telugu, hindi = prompt(SPEC, "te-IN"), prompt(SPEC, "hi-IN")
    assert "Translated versus spoken Telugu" in telugu and "Translated versus spoken Hindi" not in telugu
    assert "Translated versus spoken Hindi" in hindi and "Translated versus spoken Telugu" not in hindi
    assert "Translated versus spoken" not in prompt(SPEC, "en-IN")
