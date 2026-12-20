"""Служба проверки «что если», карточек правила и профилей: все формы ответов.

Настоящие записи уже покрывают подделку адаптера; здесь — синтетика службы:
разрешение с правилом, отказы (неявный и явным правилом), проверка тела,
карточки изменяемых и неизменяемых правил, профили и сбои CLI (503).
"""

from __future__ import annotations

import pytest

from sbx_studio.network.inspect import (
    CHECK_FAILED_CODE,
    CHECK_INVALID_CODE,
    DEFAULT_HTTP_METHOD,
    INSPECT_FAILED_CODE,
    PROFILES_UNAVAILABLE_CODE,
    RULE_NOT_FOUND_CODE,
    NetworkInspectService,
    PolicyCheckBody,
)
from sbx_studio.sbx.models import (
    PolicyCheckAnswer,
    PolicyInspectAnswer,
    PolicyProfileRecord,
    PolicyProfiles,
    PolicyRule,
    ProfilePolicyRecord,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError


class _StubApi:
    """Подмена SbxApi: возвращает заготовленные ответы или поднимает сбой CLI."""

    def __init__(
        self,
        *,
        check: PolicyCheckAnswer | SbxError | None = None,
        inspect: PolicyInspectAnswer | SbxError | None = None,
        profiles: PolicyProfiles | SbxError | None = None,
    ) -> None:
        self._check = check
        self._inspect = inspect
        self._profiles = profiles

    def policy_check(self, kind: str, target: str, **kwargs: object) -> PolicyCheckAnswer:
        if isinstance(self._check, SbxError):
            raise self._check
        assert self._check is not None
        return self._check

    def policy_inspect(self, rule_id: str) -> PolicyInspectAnswer | None:
        if isinstance(self._inspect, SbxError):
            raise self._inspect
        return self._inspect

    def policy_profiles(self) -> PolicyProfiles:
        if isinstance(self._profiles, SbxError):
            raise self._profiles
        assert self._profiles is not None
        return self._profiles


def _service(api: object) -> NetworkInspectService:
    return NetworkInspectService(client=api)  # type: ignore[arg-type]


def _cli_error(exit_code: int = 125) -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": ["sbx"], "exitCode": exit_code},
        "policy check: sbx exited with code 125",
        exit_code=exit_code,
    )


# --- проверка «что если» ------------------------------------------------------


def test_check_allowed_with_rule() -> None:
    api = _StubApi(
        check=PolicyCheckAnswer(
            allowed=True, rule="r-1", target="h.example:443", resource_value="h.example:443"
        )
    )
    view = _service(api).check(PolicyCheckBody(kind="network", target="h.example:443"))
    assert view.allowed is True
    assert view.rule_id == "r-1"
    assert view.deny_kind is None
    assert view.target == "h.example:443"
    assert view.method is None


def test_check_deny_implicit() -> None:
    api = _StubApi(
        check=PolicyCheckAnswer(allowed=False, deny_kind="implicit", reason="no rule", target="h")
    )
    view = _service(api).check(PolicyCheckBody(kind="network", target="h.example"))
    assert view.allowed is False
    assert view.deny_kind == "implicit"
    assert view.reason == "no rule"
    assert view.rule_id is None


def test_check_deny_explicit_rule() -> None:
    """Явное запрещающее правило: deny_kind не implicit, rule_id у отказа пуст."""
    api = _StubApi(
        check=PolicyCheckAnswer(
            allowed=False,
            deny_kind="explicit",
            reason='denied by policy "blocker"',
            target="blocked.example:443",
        )
    )
    view = _service(api).check(PolicyCheckBody(kind="network", target="blocked.example"))
    assert view.allowed is False
    assert view.deny_kind == "explicit"


def test_check_http_defaults_and_explicit_method() -> None:
    api = _StubApi(check=PolicyCheckAnswer(allowed=False, method="GET", type="http"))
    view = _service(api).check(
        PolicyCheckBody(kind="http", target="https://api.example.com/v1/models")
    )
    assert view.method == DEFAULT_HTTP_METHOD
    explicit = _StubApi(check=PolicyCheckAnswer(allowed=False, method="POST", type="http"))
    posted = _service(explicit).check(
        PolicyCheckBody(kind="http", target="https://api.example.com/v1", method="post")
    )
    assert posted.method == "POST"


def test_check_network_url_normalizes_to_host_and_port() -> None:
    """URL в виде network: хост и порт вычленяются, в CLI уходит host:port."""
    seen: dict[str, object] = {}

    class _Spy(_StubApi):
        def policy_check(self, kind: str, target: str, **kwargs: object) -> PolicyCheckAnswer:
            seen["kind"] = kind
            seen["target"] = target
            seen["kwargs"] = kwargs
            return PolicyCheckAnswer(allowed=False, deny_kind="implicit", target=target)

    view = _service(_Spy()).check(
        PolicyCheckBody(kind="network", target="https://api.example.com:8443/v1/models")
    )
    assert seen["target"] == "api.example.com:8443"
    assert view.target == "api.example.com:8443"


def test_check_network_url_default_port_by_scheme() -> None:
    """http(s)-URL берут порт по умолчанию; прочим схемам нужен явный порт (справка CLI)."""
    seen: dict[str, str] = {}

    class _Spy(_StubApi):
        def policy_check(self, kind: str, target: str, **kwargs: object) -> PolicyCheckAnswer:
            seen["target"] = target
            return PolicyCheckAnswer(allowed=False, deny_kind="implicit", target=target)

    _service(_Spy()).check(PolicyCheckBody(kind="network", target="http://api.example.com/v1"))
    assert seen["target"] == "api.example.com:80"
    _service(_Spy()).check(PolicyCheckBody(kind="network", target="ftp://files.example:2121"))
    assert seen["target"] == "files.example:2121"
    with pytest.raises(CodeError) as excinfo:
        _service(_Spy()).check(PolicyCheckBody(kind="network", target="ftp://files.example"))
    assert excinfo.value.body.params == {"reason": "port"}


def test_check_http_passes_target_through() -> None:
    seen: dict[str, object] = {}

    class _Spy(_StubApi):
        def policy_check(self, kind: str, target: str, **kwargs: object) -> PolicyCheckAnswer:
            seen["target"] = target
            seen["kwargs"] = kwargs
            return PolicyCheckAnswer(allowed=False, deny_kind="implicit", target=target, type=kind)

    _service(_Spy()).check(
        PolicyCheckBody(kind="http", target="https://api.example.com/v1/models", method="PUT")
    )
    assert seen["target"] == "https://api.example.com/v1/models"
    assert seen["kwargs"] == {"sandbox": None, "method": "PUT", "protocol": None}


def test_check_network_tcp_is_the_cli_default() -> None:
    """TCP — умолчание CLI: флаг уходит только для UDP (аргументы совпадают с записями чтений)."""
    seen: dict[str, object] = {}

    class _Spy(_StubApi):
        def policy_check(self, kind: str, target: str, **kwargs: object) -> PolicyCheckAnswer:
            seen["kwargs"] = kwargs
            return PolicyCheckAnswer(allowed=False, deny_kind="implicit", target=target, type=kind)

    service = _service(_Spy())
    service.check(PolicyCheckBody(kind="network", target="h.example", protocol="tcp"))
    assert seen["kwargs"] == {"sandbox": None, "method": None, "protocol": None}
    service.check(PolicyCheckBody(kind="network", target="h.example", protocol="udp"))
    assert seen["kwargs"] == {"sandbox": None, "method": None, "protocol": "udp"}


@pytest.mark.parametrize(
    ("kind", "target", "reason"),
    [
        ("network", "ftp://host.example", "port"),
        ("network", "https://", "host"),
        ("network", "host.example:99999", "port"),
        ("network", "host.example:", "port"),
        ("network", ":443", "host"),
        ("network", "host example", "chars"),
        ("network", "example.com/path", "chars"),
        ("network", " ", "empty"),
        ("http", "host.example", "scheme"),
        ("http", "ftp://host.example", "scheme"),
        ("http", "https://", "host"),
        ("http", "https://host.example:70000", "port"),
        ("http", " ", "empty"),
    ],
)
def test_check_invalid_targets(kind: str, target: str, reason: str) -> None:
    """Цель не разбирается: network.check_invalid с причиной, CLI не вызывается."""
    with pytest.raises(CodeError) as excinfo:
        _service(_StubApi()).check(PolicyCheckBody(kind=kind, target=target))  # type: ignore[arg-type]
    assert excinfo.value.body.code == CHECK_INVALID_CODE
    assert excinfo.value.body.params == {"reason": reason}


def test_check_invalid_method() -> None:
    with pytest.raises(CodeError) as excinfo:
        _service(_StubApi()).check(
            PolicyCheckBody(kind="http", target="https://h.example", method="BAD METHOD")
        )
    assert excinfo.value.body.params == {"reason": "method"}


def test_check_cli_failure_is_check_failed() -> None:
    """Сбой команды — network.check_failed (503) с кодом выхода и причиной справочника."""
    error = _cli_error()
    error.body.hints = ["cli.daemon_unreachable.action"]
    with pytest.raises(CodeError) as excinfo:
        _service(_StubApi(check=error)).check(PolicyCheckBody(kind="network", target="h.example"))
    body = excinfo.value.body
    assert body.code == CHECK_FAILED_CODE
    assert body.params == {"exitCode": 125}
    assert body.hints == ["cli.daemon_unreachable.action"]


def test_check_without_client_is_no_sbx() -> None:
    with pytest.raises(CodeError) as excinfo:
        _service(None).check(PolicyCheckBody(kind="network", target="h.example"))
    assert excinfo.value.body.code == "system.no_sbx"


# --- карточка правила ---------------------------------------------------------


def _rule(**overrides: object) -> PolicyRule:
    fields: dict[str, object] = {
        "id": "r-1",
        "policy_id": "p-1",
        "scope": "sandbox:web",
        "applies_to": "sandbox:web",
        "resource_type": "network",
        "decision": "allow",
        "resources": ["h.example:443"],
        "origin": "scoped",
        "layer": "local",
        "status": "active",
        "editable": True,
        "sandbox_id": "web",
        "provenance": {"created_via": "added"},
        "actions": ["net:connect:tcp"],
        "remove_command": "sbx policy rm network --id r-1 --sandbox web",
    }
    fields.update(overrides)
    return PolicyRule(**fields)  # type: ignore[arg-type]


def test_rule_detail_editable() -> None:
    api = _StubApi(
        inspect=PolicyInspectAnswer(
            selected="rule", policy_name="p-1", policy_id="p-1", rules=[_rule()]
        )
    )
    detail = _service(api).rule_detail("r-1")
    assert detail.id == "r-1"
    assert detail.policy_name == "p-1"
    assert detail.source == "local"
    assert detail.created_via == "added"
    assert detail.editable is True
    assert detail.note is None
    assert detail.remove_command == "sbx policy rm network --id r-1 --sandbox web"
    assert detail.http_method is None


def test_rule_detail_immutable_kit_rule() -> None:
    """Неизменяемое правило кита: пометка network.rule_immutable, команды удаления нет."""
    api = _StubApi(
        inspect=PolicyInspectAnswer(
            selected="rule",
            policy_name="p-2",
            policy_id="p-2",
            rules=[
                _rule(
                    id="r-2",
                    editable=False,
                    provenance={"created_via": "provisioned", "source": "sandboxes"},
                    remove_command=None,
                )
            ],
        )
    )
    detail = _service(api).rule_detail("r-2")
    assert detail.editable is False
    assert detail.source == "kit"
    assert detail.created_via == "provisioned"
    assert detail.note == "network.rule_immutable"
    assert detail.remove_command is None


def test_rule_detail_http_rule() -> None:
    """Расширенное правило http: метод, путь и параметры в карточке."""
    api = _StubApi(
        inspect=PolicyInspectAnswer(
            selected="rule",
            policy_name="p-1",
            policy_id="p-1",
            rules=[
                _rule(
                    resource_type="http",
                    http_method="GET",
                    http_path="/v1/models",
                    http_query=["limit=10", "page=2"],
                )
            ],
        )
    )
    detail = _service(api).rule_detail("r-1")
    assert detail.http_method == "GET"
    assert detail.http_path == "/v1/models"
    assert detail.http_query == ["limit=10", "page=2"]


def test_rule_detail_policy_name_falls_back_to_id() -> None:
    api = _StubApi(inspect=PolicyInspectAnswer(selected="rule", policy_id="p-9", rules=[_rule()]))
    assert _service(api).rule_detail("r-1").policy_name == "p-9"


def test_rule_detail_not_found_when_cli_says_not_found() -> None:
    """CLI ответил «не найдено» (None) — network.rule_not_found (404)."""
    with pytest.raises(CodeError) as excinfo:
        _service(_StubApi(inspect=None)).rule_detail("ghost")
    assert excinfo.value.body.code == RULE_NOT_FOUND_CODE
    assert excinfo.value.body.params == {"ruleId": "ghost"}


def test_rule_detail_not_found_when_rules_do_not_match() -> None:
    """Правило с таким идентификатором в rules[] нет — тоже «не найдено»."""
    api = _StubApi(inspect=PolicyInspectAnswer(selected="rule", rules=[_rule(id="other")]))
    with pytest.raises(CodeError) as excinfo:
        _service(api).rule_detail("r-1")
    assert excinfo.value.body.code == RULE_NOT_FOUND_CODE


def test_rule_detail_cli_failure_is_inspect_failed() -> None:
    with pytest.raises(CodeError) as excinfo:
        _service(_StubApi(inspect=_cli_error())).rule_detail("r-1")
    assert excinfo.value.body.code == INSPECT_FAILED_CODE
    assert excinfo.value.body.params == {"exitCode": 125}


def test_rule_detail_without_client_is_no_sbx() -> None:
    with pytest.raises(CodeError) as excinfo:
        _service(None).rule_detail("r-1")
    assert excinfo.value.body.code == "system.no_sbx"


# --- профили управления --------------------------------------------------------


def test_profiles_empty() -> None:
    view = _service(_StubApi(profiles=PolicyProfiles())).profiles()
    assert view.profiles == []
    assert view.rules_unavailable is False


def test_profiles_synthetic() -> None:
    """Синтетика: профили с политиками переносятся в вид с пометкой источника."""
    api = _StubApi(
        profiles=PolicyProfiles(
            profiles=[
                PolicyProfileRecord(
                    name="balanced",
                    selected=True,
                    editable=False,
                    policies=[
                        ProfilePolicyRecord(
                            name="remote-1",
                            origin="cloud",
                            layer="managed",
                            decision="allow",
                            resource_type="net:domain",
                        ),
                        # Политика без имени не попадает в вид.
                        ProfilePolicyRecord(),
                    ],
                ),
                # Профиль без имени пропускается.
                PolicyProfileRecord(),
            ],
            rules_unavailable=True,
        )
    )
    view = _service(api).profiles()
    assert view.rules_unavailable is True
    assert len(view.profiles) == 1
    profile = view.profiles[0]
    assert profile.name == "balanced"
    assert profile.selected is True
    assert profile.editable is False
    assert len(profile.policies) == 1
    assert profile.policies[0].name == "remote-1"
    assert profile.policies[0].origin == "cloud"
    assert profile.policies[0].resource_type == "net:domain"


def test_profiles_cli_failure_is_profiles_unavailable() -> None:
    with pytest.raises(CodeError) as excinfo:
        _service(_StubApi(profiles=_cli_error())).profiles()
    assert excinfo.value.body.code == PROFILES_UNAVAILABLE_CODE
    assert excinfo.value.body.params == {"exitCode": 125}


def test_profiles_without_client_is_no_sbx() -> None:
    with pytest.raises(CodeError) as excinfo:
        _service(None).profiles()
    assert excinfo.value.body.code == "system.no_sbx"
