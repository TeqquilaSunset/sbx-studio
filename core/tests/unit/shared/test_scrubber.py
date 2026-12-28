import base64
from urllib.parse import quote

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


def test_authorization_basic_and_proxy_masks() -> None:
    scrubber = SecretScrubber()

    assert scrubber.hide("Authorization: Basic dXNlcjpwYXNz") == f"Authorization: Basic {MASK}"
    assert scrubber.hide("authorization=Basic xxx") == f"authorization=Basic {MASK}"
    assert scrubber.hide("Proxy-Authorization: Basic dXNlcjpwYXNz") == (
        f"Proxy-Authorization: Basic {MASK}"
    )
    assert scrubber.hide("Proxy-Authorization: dXNlcjpwYXNz") == f"Proxy-Authorization: {MASK}"
    assert scrubber.hide("Authorization: Bearer short") == f"Authorization: Bearer {MASK}"
    # Повторное сокрытие ничего не портит.
    assert scrubber.hide(f"Authorization: Basic {MASK}") == f"Authorization: Basic {MASK}"
    # Обычные строки со словом Basic не трогаются.
    plain = "Basic authentication is disabled"
    assert scrubber.hide(plain) == plain


def test_hide_args_masks_header_values() -> None:
    scrubber = SecretScrubber()

    assert scrubber.hide_args(
        [
            "mcp",
            "add",
            "srv",
            "https://mcp.example.test/mcp",
            "--header",
            "Authorization: Bearer abc",
            "--header",
            "X-Api-Key=secret-value",
            "--skip-auth",
        ]
    ) == [
        "mcp",
        "add",
        "srv",
        "https://mcp.example.test/mcp",
        "--header",
        f"Authorization: {MASK}",
        "--header",
        f"X-Api-Key={MASK}",
        "--skip-auth",
    ]
    assert scrubber.hide_args(
        ["--header=Authorization: Basic dXNlcjpwYXNz", "--headers", "Proxy-Authorization: x"]
    ) == [
        f"--header=Authorization: {MASK}",
        "--headers",
        f"Proxy-Authorization: {MASK}",
    ]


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


def test_encodings_are_hidden_too() -> None:
    """NFR-SEC-07: перекодированное значение не проливается ни в одном из видов."""
    value = "ab+cd/ef?gh ij"  # спецсимволы дают разные base64-, urlsafe- и url-варианты
    scrubber = SecretScrubber()
    scrubber.register(value)
    variants = (
        base64.b64encode(value.encode()).decode(),
        base64.urlsafe_b64encode(value.encode()).decode(),
        value.encode().hex(),
        quote(value, safe=""),
    )
    assert len(set(variants)) == 4
    for variant in variants:
        assert scrubber.hide(f"leak: {variant}") == f"leak: {MASK}"


def test_long_value_is_hidden_regardless_of_case() -> None:
    scrubber = SecretScrubber()
    scrubber.register(MARKER)
    upper = MARKER.upper()
    assert scrubber.hide(f"x {upper} y") == f"x {MASK} y"
    assert scrubber.contains_registered(upper) is True


def test_short_value_keeps_case_sensitivity() -> None:
    """Короткое слово прячется только точным совпадением: иначе маска съест обрывки хешей."""
    scrubber = SecretScrubber()
    scrubber.register("a1b2")
    assert scrubber.hide("digest A1B2C3D4") == "digest A1B2C3D4"
    assert scrubber.hide("key a1b2") == f"key {MASK}"


def test_forget_removes_every_encoding() -> None:
    scrubber = SecretScrubber()
    scrubber.register("secret-value-1")
    scrubber.forget("secret-value-1")
    as_hex = b"secret-value-1".hex()
    assert scrubber.hide(as_hex) == as_hex
    assert scrubber.hide("SECRET-VALUE-1") == "SECRET-VALUE-1"
