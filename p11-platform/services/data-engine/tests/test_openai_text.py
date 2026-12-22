from unittest.mock import AsyncMock

import pytest

from utils.openai_text import chat_options, text_model


@pytest.mark.parametrize('model', [
    None, '', 'gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini',
    'gpt-4o-2024-08-06', 'gpt-4o-2024-11-20', 'gpt-4o-mini-2024-07-18',
    'gpt-4.1-2025-04-14', ' gpt-4.1-mini-2025-04-14 ',
])
def test_migrates_new_text_requests(model):
    assert text_model(model) == 'gpt-6-luna'


def test_model_override_scope():
    assert text_model('openai/gpt-4o-mini') == 'openai/gpt-6-luna'
    assert text_model(None, 'gpt-5.6-sol') == 'gpt-5.6-sol'
    for model in ['gpt-4o-mini-transcribe', 'gpt-4.1-nano', 'gpt-6.3-astra', 'gpt-5.4', 'other/gpt-4o']:
        assert text_model(model) == model
    assert chat_options('gpt-6-luna', 150, 0) == {'max_completion_tokens': 150, 'reasoning_effort': 'none', 'temperature': 0}
    assert chat_options('gpt-5.6-sol', 400, 0.1) == {'max_completion_tokens': 400}
    assert chat_options('other/alternative', 400, 0.1) == {'max_tokens': 400, 'temperature': 0.1}


@pytest.mark.asyncio
async def test_old_geo_override_reaches_provider_as_luna(monkeypatch):
    from connectors.openai_connector import OpenAIConnector
    monkeypatch.setenv('OPENAI_API_KEY', 'fixture')
    monkeypatch.setenv('GEO_OPENAI_MODEL', 'gpt-4.1-mini-2025-04-14')
    monkeypatch.setenv('GEO_ENABLE_WEB_SEARCH', 'false')
    connector = OpenAIConnector()
    try:
        create = AsyncMock(side_effect=RuntimeError('fixture'))
        monkeypatch.setattr(connector.client.chat.completions, 'create', create)
        result = await connector.invoke({'brandName': 'Fixture', 'queryText': 'Fixture'})
        assert result['raw'] == {'error': 'fixture', 'model': 'gpt-6-luna'}
        assert create.await_count == 1
        params = create.await_args.kwargs
        assert params['model'] == 'gpt-6-luna' and params['max_completion_tokens'] == 2000
        assert params['reasoning_effort'] == 'none'
        assert 'max_tokens' not in params
    finally:
        await connector.client.close()
