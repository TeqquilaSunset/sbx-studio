"""Исключения прокси при создании песочницы: значения по умолчанию и пользователя."""

from sbx_studio.sandboxes.environment import DEFAULT_NO_PROXY, with_proxy_exceptions


def test_defaults_are_added_when_absent() -> None:
    assert with_proxy_exceptions({}) == {"NO_PROXY": DEFAULT_NO_PROXY, "no_proxy": DEFAULT_NO_PROXY}
    assert with_proxy_exceptions({"A": "1"}) == {
        "A": "1",
        "NO_PROXY": DEFAULT_NO_PROXY,
        "no_proxy": DEFAULT_NO_PROXY,
    }
    assert "0.0.0.0" in DEFAULT_NO_PROXY


def test_user_values_are_kept_and_mirrored() -> None:
    both = {"NO_PROXY": "a", "no_proxy": "b"}
    assert with_proxy_exceptions(both) == both
    only_upper = with_proxy_exceptions({"NO_PROXY": "localhost,0.0.0.0"})
    assert only_upper == {"NO_PROXY": "localhost,0.0.0.0", "no_proxy": "localhost,0.0.0.0"}
    only_lower = with_proxy_exceptions({"no_proxy": "localhost,0.0.0.0"})
    assert only_lower == {"NO_PROXY": "localhost,0.0.0.0", "no_proxy": "localhost,0.0.0.0"}


def test_input_mapping_is_not_changed() -> None:
    source = {"A": "1"}
    result = with_proxy_exceptions(source)
    assert source == {"A": "1"}
    assert result is not source
