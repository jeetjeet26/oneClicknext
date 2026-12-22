"""Text-model defaults for new jobs. Preserve recorded requests for replay."""
import re

DEFAULT_TEXT_MODEL = 'gpt-6-luna'
_RETIRED = re.compile(r'(openai/)?gpt-(?:4o|4\.1)(?:-mini)?(?:-\d{4}-\d{2}-\d{2})?', re.I)


def text_model(configured: str | None, fallback: str = DEFAULT_TEXT_MODEL) -> str:
    name = (configured or '').strip()
    match = _RETIRED.fullmatch(name)
    if match:
        return (match[1] or '') + DEFAULT_TEXT_MODEL
    return name or fallback


def chat_options(model: str, limit: int, temperature: float | None = None) -> dict:
    """Luna can keep sampling and a small output budget with reasoning disabled."""
    modern = re.match(r'^(?:openai/)?gpt-[5-9]', model, re.I)
    luna = re.fullmatch(r'(?:openai/)?gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?', model, re.I)
    params = {'max_completion_tokens' if modern else 'max_tokens': limit}
    if luna:
        params['reasoning_effort'] = 'none'
    if temperature is not None and (luna or not modern):
        params['temperature'] = temperature
    return params
