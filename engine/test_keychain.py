import ctypes as C
import hmac
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import keychain
from errors import RequestError


class KeychainTests(unittest.TestCase):
    def assert_code(self, code, call, *args):
        with self.assertRaises(RequestError) as result:
            call(*args)
        self.assertEqual(result.exception.code, code)

    def test_statuses_keep_missing_denied_and_unavailable_distinct(self):
        for status, code in [
            (-25300, "KEY_NOT_FOUND"),
            (-25293, "KEYCHAIN_DENIED"),
            (-25308, "KEYCHAIN_DENIED"),
            (-34020, "KEYCHAIN_DENIED"),
            (-25291, "KEYCHAIN_UNAVAILABLE"),
            (-25307, "KEYCHAIN_UNAVAILABLE"),
        ]:
            with self.subTest(status=status):
                self.assert_code(code, keychain._check, status)

    def test_validation_does_not_open_a_keychain(self):
        with patch.object(keychain, "_security") as native:
            self.assert_code("INVALID_PARAMS", keychain.set_key, "합성 공급자", "  ")
            self.assert_code("INVALID_PARAMS", keychain.set_key, "합성 공급자", "\ud800")
            self.assert_code("INVALID_PARAMS", keychain.has_key, "a\0b")
            self.assert_code("INVALID_PARAMS", keychain.get_key, "")
            native.assert_not_called()

    def test_other_platform_returns_safe_unavailable_error(self):
        with patch.object(keychain.sys, "platform", "linux"):
            keychain._security.cache_clear()
            self.assert_code("KEYCHAIN_UNAVAILABLE", keychain.has_key, "합성 공급자")


@unittest.skipUnless(
    sys.platform == "darwin" and os.getenv("DEVLOG_RUN_MACOS_KEYCHAIN_TESTS") == "1",
    "별도 임시 macOS 키체인 통합 검수는 명시적으로 실행합니다.",
)
class MacKeychainIntegrationTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory(prefix="devlog-keychain-test-"))
        path = Path(directory) / "synthetic.keychain"
        self.api = keychain._security()
        reference = C.c_void_p()
        create = keychain._bind(
            self.api.library, "SecKeychainCreate", C.c_int32,
            C.c_char_p, C.c_uint32, C.c_void_p, C.c_ubyte, C.c_void_p, C.POINTER(C.c_void_p),
        )
        password = b"devlog-synthetic-test-keychain"
        with keychain._without_prompts(self.api):
            status = create(os.fsencode(path), len(password), password, False, None, C.byref(reference))
        self.assertEqual(status, keychain.SUCCESS, "별도 테스트 키체인 생성 실패")
        self.assertTrue(reference)
        self.reference = reference
        self.addCleanup(self.delete_test_keychain, path)
        store = keychain._Keychain(service=f"local.devlog.agent.test.{uuid4().hex}", reference=reference)
        self.enterContext(patch.object(keychain, "_keychain", store))

    def delete_test_keychain(self, path):
        delete = keychain._bind(self.api.library, "SecKeychainDelete", C.c_int32, C.c_void_p)
        try:
            with keychain._without_prompts(self.api):
                self.assertEqual(delete(self.reference), keychain.SUCCESS, "별도 테스트 키체인 정리 실패")
        finally:
            self.api.release(self.reference)
        self.assertFalse(path.exists())
        self.assertFalse(path.with_name(path.name + "-db").exists())

    def test_lifecycle_and_lock_in_isolated_keychain(self):
        account, other = "합성-공급자-a", "합성-공급자-b"
        first, second, other_key = "합성-키-하나", "합성-키-둘", "isolated-synthetic-key"
        self.assertFalse(keychain.has_key(account))
        with self.assertRaises(RequestError) as missing:
            keychain.get_key(account)
        self.assertEqual(missing.exception.code, "KEY_NOT_FOUND")
        keychain.delete_key(account)

        keychain.set_key(account, first)
        keychain.set_key(other, other_key)
        self.assertTrue(keychain.has_key(account))
        self.assertTrue(hmac.compare_digest(keychain.get_key(account).encode(), first.encode()))
        keychain.set_key(account, second)
        self.assertTrue(hmac.compare_digest(keychain.get_key(account).encode(), second.encode()))
        self.assertTrue(hmac.compare_digest(keychain.get_key(other), other_key))
        keychain.delete_key(account)
        self.assertFalse(keychain.has_key(account))
        self.assertTrue(keychain.has_key(other))

        lock = keychain._bind(self.api.library, "SecKeychainLock", C.c_int32, C.c_void_p)
        self.assertEqual(lock(self.reference), keychain.SUCCESS)
        for operation in (keychain.has_key, keychain.get_key, keychain.delete_key):
            with self.subTest(operation=operation.__name__), self.assertRaises(RequestError) as locked:
                operation(other)
            self.assertEqual(locked.exception.code, "KEYCHAIN_LOCKED")
