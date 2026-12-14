import base64

from sbx_studio.shared.scrubber import MASK, SecretScrubber

MARKER = "sk-probe-MARKER-0123456789abcdef"


def test_registered_value_is_hidden_in_text_and_args() -> None:
    scrubber = SecretScrubber()
    assert scrubber.register(MARKER) is True

    assert MARKER not in scrubber.hide(f"env OPENAI_API_KEY={MARKER} done")
    assert scrubber.hide_args(["secret", "set", "my-key", f"--value={MARKER}", "plain"]) == [
        "secret",
        "set",
        "my-key",
        "--value=" + MASK,
        "plain",
    ]


def test_encoded_variants_are_hidden_too() -> None:
    scrubber = SecretScrubber()
    scrubber.register("p@ss word/with:symbols")
    encoded = base64.b64encode(b"p@ss word/with:symbols").decode()

    assert encoded not in scrubber.hide(f"child printed {encoded}")
    assert scrubber.hide("p%40ss%20word%2Fwith%3Asymbols") == MASK


def test_longer_value_wins_over_its_prefix() -> None:
    scrubber = SecretScrubber()
    scrubber.register("abcdefghijkl")
    scrubber.register("abcdef")

    assert scrubber.hide("x abcdefghijkl y abcdef") == f"x {MASK} y {MASK}"


def test_short_values_are_not_registered() -> None:
    scrubber = SecretScrubber()

    assert scrubber.register("") is False
    assert scrubber.register("abc") is False
    assert scrubber.hide("abc") == "abc"


def test_looks_like_secret_is_hidden_without_registration() -> None:
    scrubber = SecretScrubber()

    assert scrubber.hide("key sk-abcdefghijklmnopqrstuvwxyz") == f"key sk-{MASK}"
    assert scrubber.hide("Authorization: Bearer abcdef123456789") == f"Authorization: Bearer {MASK}"
    assert scrubber.hide("password=hunter2hunter2") == f"password={MASK}"
    assert "eyJ" not in scrubber.hide(
        "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"
    )
    # Обычные данные не трогаются: дайджесты и адреса остаются как есть.
    digest = "sha256:" + "a1b2c3d4" * 8
    assert scrubber.hide(digest) == digest
    assert scrubber.hide("https://example.com/v2/library/dotnet:10.0/tags/list") == (
        "https://example.com/v2/library/dotnet:10.0/tags/list"
    )


def test_forget_removes_value_and_variants() -> None:
    scrubber = SecretScrubber()
    scrubber.register("secret-value-1")
    scrubber.forget("secret-value-1")

    assert scrubber.contains_registered("secret-value-1") is False
    assert scrubber.hide("secret-value-1") == "secret-value-1"


def test_marker_is_not_found_in_any_output() -> None:
    """Автотест с маркером (демонстрация 7): значения нет ни в тексте, ни в аргументах."""
    scrubber = SecretScrubber()
    scrubber.register(MARKER)
    outputs = [
        scrubber.hide(f"step 1: using key {MARKER} for provider"),
        scrubber.hide(f"child printed {base64.b64encode(MARKER.encode()).decode()}"),
        " ".join(scrubber.hide_args(["sbx", "secret", "set", "k", f"--value={MARKER}"])),
    ]

    assert all(MARKER not in out for out in outputs)
    assert not any(scrubber.contains_registered(out) for out in outputs)
