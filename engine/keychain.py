import ctypes as C
import sys
from contextlib import contextmanager
from functools import lru_cache
from threading import Lock

from errors import RequestError


SERVICE = "local.devlog.agent.ai"
SUCCESS = 0
DUPLICATE_ITEM = -25299
ITEM_NOT_FOUND = -25300
INVALID_ITEM = -25304
INTERACTION_BLOCKED = {-25308, -25315}
ACCESS_DENIED = {-128, -25243, -25292, -25293, -25309, -25317, -34018, -34020}
UNLOCKED = 1

_interaction_lock = Lock()


def _locked_error():
    return RequestError("KEYCHAIN_LOCKED", "macOS 키체인 잠금을 해제한 뒤 다시 시도하세요.")


def _unavailable_error():
    return RequestError("KEYCHAIN_UNAVAILABLE", "macOS 키체인을 사용할 수 없습니다.")


def _check(status, *, api=None, reference=None):
    if status == SUCCESS:
        return
    if status == ITEM_NOT_FOUND:
        raise RequestError("KEY_NOT_FOUND", "이 공급자의 API 키가 등록되어 있지 않습니다.")
    if status in INTERACTION_BLOCKED:
        state = C.c_uint32()
        if api is not None and api.status(reference, C.byref(state)) == SUCCESS and not state.value & UNLOCKED:
            raise _locked_error()
    if status in ACCESS_DENIED or status in INTERACTION_BLOCKED:
        raise RequestError("KEYCHAIN_DENIED", "macOS 키체인에서 API 키에 접근할 권한을 확인하세요.")
    raise _unavailable_error()


def _bind(library, name, result, *arguments):
    function = getattr(library, name)
    function.restype = result
    function.argtypes = arguments
    return function


class _Security:
    def __init__(self):
        self.library = C.CDLL("/System/Library/Frameworks/Security.framework/Security")
        core = C.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
        result, integer, reference, string = C.c_int32, C.c_uint32, C.c_void_p, C.c_char_p
        reference_out = C.POINTER(reference)
        key_identity = (reference, integer, string, integer, string)
        self.release = _bind(core, "CFRelease", None, reference)
        self.default = _bind(self.library, "SecKeychainCopyDefault", result, reference_out)
        self.status = _bind(self.library, "SecKeychainGetStatus", result, reference, C.POINTER(integer))
        self.get_interaction = _bind(self.library, "SecKeychainGetUserInteractionAllowed", result, C.POINTER(C.c_ubyte))
        self.set_interaction = _bind(self.library, "SecKeychainSetUserInteractionAllowed", result, C.c_ubyte)
        self.find = _bind(
            self.library, "SecKeychainFindGenericPassword", result,
            *key_identity, C.POINTER(integer), reference_out, reference_out,
        )
        self.add = _bind(self.library, "SecKeychainAddGenericPassword", result, *key_identity, integer, reference, reference_out)
        self.update = _bind(self.library, "SecKeychainItemModifyAttributesAndData", result, reference, reference, integer, reference)
        self.delete = _bind(self.library, "SecKeychainItemDelete", result, reference)
        self.free_content = _bind(self.library, "SecKeychainItemFreeContent", result, reference, reference)


@lru_cache(maxsize=1)
def _security():
    if sys.platform != "darwin":
        raise _unavailable_error()
    try:
        return _Security()
    except (OSError, AttributeError):
        raise _unavailable_error() from None


@contextmanager
def _without_prompts(api):
    # 파일 기반 키체인의 상호작용 설정은 이 엔진 프로세스에 적용된다.
    with _interaction_lock:
        allowed = C.c_ubyte()
        _check(api.get_interaction(C.byref(allowed)))
        if allowed.value:
            _check(api.set_interaction(0))
        try:
            yield
        finally:
            if allowed.value:
                api.set_interaction(allowed.value)


def _account(provider):
    if not isinstance(provider, str) or not provider.strip() or "\0" in provider:
        raise RequestError("INVALID_PARAMS", "API 키의 공급자 ID를 확인하세요.")
    try:
        return provider.encode("utf-8")
    except UnicodeError:
        raise RequestError("INVALID_PARAMS", "API 키의 공급자 ID를 확인하세요.") from None


class _Keychain:
    def __init__(self, service=SERVICE, reference=None):
        self._service = service.encode("utf-8")
        self._reference = reference

    @contextmanager
    def _open(self, provider):
        account = _account(provider)
        api = _security()
        with _without_prompts(api):
            reference = self._reference
            default = C.c_void_p()
            try:
                if reference is None:
                    _check(api.default(C.byref(default)))
                    reference = default
                if not reference:
                    raise _unavailable_error()
                state = C.c_uint32()
                _check(api.status(reference, C.byref(state)))
                if not state.value & UNLOCKED:
                    raise _locked_error()
                yield api, (reference, len(self._service), self._service, len(account), account)
            finally:
                if default:
                    api.release(default)

    @contextmanager
    def _find_item(self, api, identity):
        item = C.c_void_p()
        try:
            status = api.find(*identity, None, None, C.byref(item))
            if status != ITEM_NOT_FOUND:
                _check(status, api=api, reference=identity[0])
                if not item:
                    raise _unavailable_error()
            yield item if status == SUCCESS else None
        finally:
            if item:
                api.release(item)

    def has_key(self, provider):
        with self._open(provider) as (api, identity), self._find_item(api, identity) as item:
            return item is not None

    def get_key(self, provider):
        with self._open(provider) as (api, identity):
            length, data = C.c_uint32(), C.c_void_p()
            try:
                status = api.find(*identity, C.byref(length), C.byref(data), None)
                _check(status, api=api, reference=identity[0])
                if not data or not length.value:
                    raise _unavailable_error()
                try:
                    return C.string_at(data, length.value).decode("utf-8")
                except UnicodeError:
                    raise _unavailable_error() from None
            finally:
                if data:
                    C.memset(data, 0, length.value)
                    api.free_content(None, data)

    def set_key(self, provider, key):
        if not isinstance(key, str) or not key.strip():
            raise RequestError("INVALID_PARAMS", "등록할 API 키를 입력하세요.")
        try:
            encoded = bytearray(key, "utf-8")
        except UnicodeError:
            raise RequestError("INVALID_PARAMS", "등록할 API 키를 확인하세요.") from None
        payload = (C.c_ubyte * len(encoded)).from_buffer(encoded)
        try:
            with self._open(provider) as (api, identity):
                self._add_or_update(api, identity, payload)
        finally:
            C.memset(payload, 0, len(payload))

    def _add_or_update(self, api, identity, payload):
        # 항목 삭제가 교체와 겹치면 추가를 한 번 더 시도한다.
        for _ in range(2):
            status = api.add(*identity, len(payload), payload, None)
            if status != DUPLICATE_ITEM:
                _check(status, api=api, reference=identity[0])
                return

            with self._find_item(api, identity) as item:
                if item is None:
                    continue
                status = api.update(item, None, len(payload), payload)
                if status not in (ITEM_NOT_FOUND, INVALID_ITEM):
                    _check(status, api=api, reference=identity[0])
                    return
        raise RequestError("CONFLICT", "API 키가 동시에 변경되었습니다. 다시 시도하세요.")

    def delete_key(self, provider):
        with self._open(provider) as (api, identity), self._find_item(api, identity) as item:
            if item is not None:
                status = api.delete(item)
                if status not in (ITEM_NOT_FOUND, INVALID_ITEM):
                    _check(status, api=api, reference=identity[0])


_keychain = _Keychain()


def has_key(provider):
    return _keychain.has_key(provider)


def get_key(provider):
    return _keychain.get_key(provider)


def set_key(provider, key):
    _keychain.set_key(provider, key)


def delete_key(provider):
    _keychain.delete_key(provider)
