import os
import unittest
from unittest.mock import patch

os.environ["OTP_API_KEY"] = "k" * 20
from fastapi.testclient import TestClient  # noqa: E402
import main  # noqa: E402

H = {"X-Api-Key": "k" * 20}
c = TestClient(main.app)


class OtpTests(unittest.TestCase):
    def setUp(self):
        main._codes.clear()
        main._sent.clear()

    def code(self, email="person@example.test"):
        with patch("main._email_otp", return_value=True), patch("main.secrets.randbelow", return_value=12345):
            response = c.post("/otp/send", json={"email": email}, headers=H)
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["delivered"])
        return "012345"

    def check(self, otp, email="person@example.test"):
        return c.post("/otp/verify", json={"email": email, "otp": otp}, headers=H).json()["valid"]

    def test_key_required(self):
        self.assertEqual(c.post("/otp/send", json={"email": "person@example.test"}).status_code, 401)
        self.assertEqual(c.post("/otp/send", json={"email": "person@example.test"}, headers={"X-Api-Key": "x" * 20}).status_code, 401)

    def test_right_code_works_once(self):
        otp = self.code()
        self.assertEqual(len(otp), 6)
        self.assertTrue(self.check(otp))
        self.assertFalse(self.check(otp))

    def test_wrong_code_and_lockout(self):
        otp = self.code()
        wrong = "000000" if otp != "000000" else "111111"
        for _ in range(5):
            self.assertFalse(self.check(wrong))
        self.assertFalse(self.check(otp))  # thrown away after too many tries

    def test_expiry(self):
        otp = self.code()
        main._codes["person@example.test"]["expires"] = 0
        self.assertFalse(self.check(otp))

    def test_resend_wait_and_bad_email(self):
        self.code()
        self.assertEqual(c.post("/otp/send", json={"email": "person@example.test"}, headers=H).status_code, 429)
        self.assertEqual(c.post("/otp/send", json={"email": "bad"}, headers=H).status_code, 422)

    def test_code_not_stored_in_plain(self):
        otp = self.code()
        self.assertNotIn(otp, str(main._codes))


if __name__ == "__main__":
    unittest.main()
