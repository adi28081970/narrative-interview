import concurrent.futures
import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
import urllib.error
import urllib.request
from unittest.mock import patch

import server


class Client:
    def __init__(self):
        self.cookie = ""

    def send(self, route, data=None, expected=200):
        body = json.dumps(data).encode() if data is not None else None
        request = urllib.request.Request(server.ORIGIN + route, data=body, headers={
            "Origin": server.ORIGIN, "Content-Type": "application/json", "Cookie": self.cookie})
        try:
            response = urllib.request.urlopen(request, timeout=12)
        except urllib.error.HTTPError as exc:
            response = exc
        with response:
            assert response.status == expected, (route, response.status, response.read())
            if response.headers.get("Set-Cookie"):
                self.cookie = response.headers["Set-Cookie"].split(";", 1)[0]
            return response.read()

    def api(self, path, data=None, expected=200):
        return json.loads(self.send("/api/" + path, data, expected))

    def action(self, mode, stage, text=None, expected=200):
        state = self.api("state")
        return self.api("action", {"mode": mode, "stage": stage,
                                   "revision": state["revision"], "text": text}, expected)


class Acceptance(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        server.DB = Path(cls.temp.name) / "test.sqlite3"
        server.TEACHER = server.initialize()
        cls.http = server.LocalServer(("127.0.0.1", 0), server.Handler)
        server.PORT = cls.http.server_port
        server.ORIGIN = f"http://127.0.0.1:{server.PORT}"
        cls.worker = threading.Thread(target=cls.http.serve_forever, daemon=True)
        cls.worker.start()

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.worker.join()
        cls.http.server_close()
        cls.temp.cleanup()

    def group(self, count, budget=0, quota=50):
        teacher = Client()
        teacher.api("login", {"code": server.TEACHER})
        codes = teacher.api("admin", {"mode": "create", "name": "קבוצת ניסוי",
                                      "count": count, "quota": quota, "budget": budget})["codes"]
        group = teacher.api("state")["groups"][0]["id"]
        return teacher, codes, group

    def test_three_separate_stages_and_private_records(self):
        teacher, codes, group = self.group(2)
        student = Client()
        other = Client()
        self.assertIn("ראיון נרטיבי".encode(), student.send("/"))
        student.send("/SPEC.md", expected=401)
        student.api("login", {"code": codes[0]["code"]})
        other.api("login", {"code": codes[1]["code"]})
        student.api("admin", {"mode": "issue", "group": group, "count": 1}, 403)
        teacher.api("action", {"mode": "start", "stage": 1}, 403)
        self.assertEqual(student.api("state")["stages"], 7)
        student.action("start", 2, expected=403)
        teacher.api("admin", {"mode": "update", "group": group, "name": "קבוצת ניסוי",
                              "quota": 50, "budget": 0, "stages": 7, "enabled": True})
        student.action("start", 3, expected=403)
        for stage, sample in enumerate(server.SAMPLES[:2], 1):
            student.action("start", stage)
            self.assertTrue(student.action("hint", stage)["text"])
            student.action("feedback", stage, expected=400)
            student.action("sample", stage, expected=400)
            for i, reply in enumerate(sample["replies"]):
                question = f"ניסוח שלי לחלק {stage}, פנייה {i}"
                self.assertEqual(student.action("chat", stage, question)["text"], reply)
                messages = student.api("state")["record"]["stages"][stage - 1]["messages"]
                self.assertEqual(messages[-2], {"role": "user", "text": question})
            self.assertIn(question, student.action("feedback", stage)["text"])
            student.action("chat", stage, "עוד פנייה", expected=400)
        progress = next(row for row in teacher.api("state")["groups"] if row["id"] == group)
        self.assertEqual(progress["completed"], [1, 1, 0])
        self.assertEqual(progress["letters_completed"], 0)
        record = student.api("state")["record"]
        for session in record["stages"][:2]:
            self.assertLessEqual(session["started_at"], session["last_reply_at"])
            self.assertLessEqual(session["last_reply_at"], session["completed_at"])
        self.assertIn("המבקר", record["stages"][0]["messages"][2]["text"])
        self.assertIn("המבקר", record["stages"][1]["messages"][0]["text"])
        self.assertEqual(record["stages"][2]["messages"], [])
        student.action("start", 3)
        student.action("chat", 3, "בדיקה", expected=400)
        self.assertEqual(other.api("state")["record"], server.fresh())
        self.assertNotIn("record", teacher.api("state"))
        student.action("draft", 3, "נועה, כתבת על המבקר ועל הרגע שבו הקשבתי.")
        renewed = Client()
        renewed.api("login", {"code": codes[0]["code"]})
        self.assertIn("המבקר", renewed.api("state")["record"]["draft"])
        result = renewed.action("letter", 3, "נועה, המבקר על הכתף. איך היית רוצה להמשיך?")
        for heading in server.HEADINGS:
            self.assertIn(heading, result["text"])
        self.assertEqual(len(renewed.api("state")["record"]["letters"]), 1)
        renewed.action("share_feedback", 3, True)
        shared = next(item for item in teacher.api("state")["groups"] if item["id"] == group)["roster"][0]
        self.assertTrue(all(shared["shared_feedback"]["stages"][:2]))
        self.assertTrue(shared["shared_feedback"]["letters"])
        self.assertTrue(all(seconds is not None for seconds in shared["seconds"]))
        renewed.action("share_feedback", 3, False)
        private = next(item for item in teacher.api("state")["groups"] if item["id"] == group)["roster"][0]
        self.assertIsNone(private["shared_feedback"])
        renewed.action("delete", 3)
        self.assertNotIn("role", student.api("state"))
        student.api("login", {"code": codes[0]["code"]}, 401)

    def test_36_parallel_students_and_budget(self):
        teacher, codes, group = self.group(36, budget=1, quota=1)
        def slow_model(*args):
            return "לא ממש ידעתי מה לעשות.", 12, 4, 0
        with patch.object(server, "LIVE", True), patch.object(server, "INPUT_RATE", 5000), patch.object(server, "OUTPUT_RATE", 10000), patch.object(server, "model_request", return_value=(b"test", 100000)), patch.object(server, "call_model", side_effect=slow_model):
            def attempt(code):
                student = Client()
                student.api("login", {"code": code["code"]})
                student.action("start", 1)
                state = student.api("state")
                data = {"mode": "chat", "stage": 1, "revision": state["revision"], "text": "מה הרגשת?"}
                request = urllib.request.Request(server.ORIGIN + "/api/action",
                    data=json.dumps(data).encode(), headers={"Origin": server.ORIGIN,
                    "Content-Type": "application/json", "Cookie": student.cookie})
                try:
                    with urllib.request.urlopen(request, timeout=15) as response:
                        self.assertIn("text", json.load(response))
                    student.action("chat", 1, "מה הרגשת?", expected=429)
                    return True
                except urllib.error.HTTPError as exc:
                    self.assertEqual(exc.code, 429)
                    return False
            with concurrent.futures.ThreadPoolExecutor(max_workers=36) as pool:
                self.assertEqual(sum(pool.map(attempt, codes)), 10)
        usage = next(item for item in teacher.api("state")["groups"] if item["id"] == group)
        self.assertEqual((usage["calls"], usage["reserved"], usage["spent"], usage["input_tokens"]), (10, 1000000, 1000000, 120))


    def test_60_concurrent_interviews_keep_answers_private(self):
        _, codes, _ = self.group(60, budget=100)
        barrier = threading.Barrier(60, timeout=25)
        def provider(body, mode, _messages):
            payload = json.loads(json.loads(body)["input"])
            question = payload["history"][-1]["messages"][-1]["text"]
            barrier.wait()
            return "תשובה אישית עבור " + question, 5100, 60, 0

        def interview(code):
            student = Client()
            student.api("login", {"code": code["code"]})
            student.action("start", 1)
            for turn in (1, 2):
                question = f"סימולציה {code['ordinal']}, סבב {turn}."
                self.assertEqual(student.action("chat", 1, question)["text"], "תשובה אישית עבור " + question)
            history = student.api("state")["record"]["stages"][0]["messages"]
            self.assertEqual(len(history), 5)
            self.assertEqual([line["text"] for line in history if line["role"] == "user"],
                             [f"סימולציה {code['ordinal']}, סבב {turn}." for turn in (1, 2)])
        with patch.object(server, "LIVE", True), patch.object(server, "call_model", side_effect=provider) as fake:
            with concurrent.futures.ThreadPoolExecutor(max_workers=60) as pool:
                list(pool.map(interview, codes))
            self.assertEqual(fake.call_count, 120)

    def test_cohort_link_capacity_guidance_and_archiving(self):
        teacher, codes, group = self.group(1)
        student = Client()
        student.api("login", {"code": codes[0]["code"], "group": group + 1}, 401)
        student.api("login", {"code": codes[0]["code"], "group": group})
        teacher.api("admin", {"mode": "issue", "group": group, "count": 1}, 400)
        teacher.api("admin", {"mode": "update", "group": group, "name": "מחזור חדש",
                              "quota": 50, "budget": 50, "capacity": 2, "stages": 7,
                              "enabled": True, "guidance": "הנחיה לבדיקת המשכיות",
                              "protocols": ["פתחו בשיקוף\nבדקו את השם", "", ""]})
        code = teacher.api("admin", {"mode": "issue", "group": group, "count": 1,
                                     "names": ["משתתפת לדוגמה"]})["codes"][0]
        self.assertEqual(code["name"], "משתתפת לדוגמה")
        roster = next(group_row["roster"] for group_row in teacher.api("state")["groups"]
                      if group_row["id"] == group)
        self.assertEqual(roster[1], {"ordinal": 2, "name": "משתתפת לדוגמה", "code": code["code"],
                                     "stages": ["new", "new", "new"], "letter": False,
                                     "seconds": [None, None, None], "shared_feedback": None})
        self.assertNotIn("roster", student.api("state"))
        self.assertEqual(student.api("state")["protocols"][0],
                         ["פתחו בשיקוף", "בדקו את השם", "הנחיה לבדיקת המשכיות"])
        replacement = teacher.api("admin", {"mode": "participant", "group": group,
                                     "ordinal": 1, "name": "", "replace_code": True})["codes"][0]["code"]
        student.api("login", {"code": codes[0]["code"]}, 401)
        student.api("login", {"code": replacement})
        student.action("start", 1)
        teacher.api("admin", {"mode": "archive", "group": group})
        student.action("start", 1, expected=403)
        teacher.api("admin", {"mode": "restore", "group": group})
        student.action("start", 1, expected=403)

    def test_gemini_adapter_formats_request_and_records_thinking_usage(self):
        raw = {"usageMetadata": {"promptTokenCount": 100, "candidatesTokenCount": 12,
                                 "thoughtsTokenCount": 3, "cachedContentTokenCount": 20},
               "candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": "תשובה לבדיקה"}]}}]}
        with patch.multiple(server, PROVIDER="gemini", MODEL="gemini-3.1-flash-lite", KEY="test-key"), \
                patch.object(server.urllib.request, "urlopen", return_value=io.StringIO(json.dumps(raw))) as model:
            body, _ = server.model_request("chat", 1, server.fresh(), "מה קרה?", "")
            self.assertEqual(server.call_model(body, "chat", []), ("תשובה לבדיקה", 100, 15, 20))
            request = model.call_args.args[0]
            self.assertTrue(request.full_url.endswith("gemini-3.1-flash-lite:generateContent"))
            self.assertEqual(json.loads(request.data)["generationConfig"]["thinkingConfig"]["thinkingLevel"], "MINIMAL")

    def test_live_allows_the_150th_turn_and_stops_the_151st(self):
        _, codes, _ = self.group(1)
        student = Client()
        student.api("login", {"code": codes[0]["code"]})
        with patch.object(server, "LIVE", True), patch.object(server, "call_model", return_value=("תשובה", 1, 1, 0)):
            student.action("start", 1)
            with server.db() as connection:
                row = connection.execute("SELECT id,record FROM students WHERE secret=?",
                                         (server.digest(codes[0]["code"]),)).fetchone()
                record = json.loads(row["record"])
                record["stages"][0]["messages"].extend(
                    [{"role": "user", "text": "שאלה"}, {"role": "assistant", "text": "תשובה"}] * 149)
                server.save(connection, row["id"], record)
            self.assertEqual(student.api("state")["turnLimits"], [150, 150, 0])
            student.action("chat", 1, "פנייה 150")
            student.action("chat", 1, "פנייה 151", expected=400)

    def test_permanent_group_deletion_and_defaults(self):
        teacher = Client()
        teacher.api("login", {"code": server.TEACHER})
        group = teacher.api("admin", {"mode": "create", "name": "קבוצה למחיקה", "count": 1})
        ident = group["group"]
        code = group["codes"][0]["code"]
        settings = next(item for item in teacher.api("state")["groups"] if item["id"] == ident)
        self.assertEqual((settings["quota"], settings["budget"], settings["turn_cap"]), (400, 100000000, 150))
        student = Client()
        student.api("login", {"code": code})
        student.action("start", 1)
        deletion = {"mode": "delete_group", "group": ident, "confirmation": "קבוצה למחיקה"}
        teacher.api("admin", deletion, 400)
        teacher.api("admin", {"mode": "archive", "group": ident})
        teacher.api("admin", {**deletion, "confirmation": "שם שגוי"}, 400)
        teacher.api("admin", deletion)
        self.assertNotIn("role", student.api("state"))
        student.api("login", {"code": code}, 401)
        new_group = teacher.api("admin", {"mode": "create", "name": "מחזור חדש", "count": 1})
        self.assertGreater(new_group["group"], ident)

    def test_draft_survives_provider_timeout_and_rate_limit(self):
        _, codes, _ = self.group(2, budget=100)
        first, second = Client(), Client()
        first.api("login", {"code": codes[0]["code"]})
        second.api("login", {"code": codes[1]["code"]})
        with patch.multiple(server, LIVE=True, RPM=1, TPM=100000), \
                patch.object(server, "call_model", side_effect=TimeoutError()) as provider:
            first.action("start", 1)
            second.action("start", 1)
            first.action("chat", 1, "שאלה שנשמרה לאחר תקלה", expected=502)
            second.action("chat", 1, "שאלה שנשמרה לאחר עומס", expected=429)
            self.assertEqual(provider.call_count, 1)
        renewed = Client()
        renewed.api("login", {"code": codes[0]["code"]})
        self.assertEqual(renewed.api("state")["record"]["stages"][0]["pending"], "שאלה שנשמרה לאחר תקלה")
        self.assertEqual(second.api("state")["record"]["stages"][0]["pending"], "שאלה שנשמרה לאחר עומס")
        with patch.object(server, "LIVE", True), patch.object(server, "call_model", return_value=("תשובה", 10, 5, 0)):
            renewed.action("chat", 1, "שאלה שנשמרה לאחר תקלה")
        history = renewed.api("state")["record"]["stages"][0]
        self.assertNotIn("pending", history)
        self.assertEqual(len(history["messages"]), 3)
        with server.db() as connection:
            connection.execute("DELETE FROM rate_window")

    def test_budget_settles_reported_usage_and_keeps_unconfirmed_holds(self):
        teacher, codes, group = self.group(1, budget=1)
        student = Client()
        student.api("login", {"code": codes[0]["code"]})
        with patch.multiple(server, LIVE=True, INPUT_RATE=1000, CACHED_RATE=100, OUTPUT_RATE=1000), \
                patch.object(server, "model_request", return_value=(b"test", 400000)), \
                patch.object(server, "call_model", side_effect=[
                    ("תשובה", 100, 10, 50), (None, 100, 10, 50), TimeoutError(), TimeoutError()]) as provider:
            student.action("start", 1)
            student.action("chat", 1, "איך זה הרגיש?")
            student.action("chat", 1, "ומה היום?", expected=502)
            student.action("chat", 1, "מי עוד היה שם?", expected=502)
            student.action("chat", 1, "מה קרה אחר כך?", expected=502)
            student.action("chat", 1, "מה חשבת?", expected=429)
            self.assertEqual(provider.call_count, 4)
        usage = next(item for item in teacher.api("state")["groups"] if item["id"] == group)
        self.assertEqual((usage["spent"], usage["reserved"], usage["cached_tokens"]),
                         (130000, 930000, 100))
        self.assertEqual(len(student.api("state")["record"]["stages"][0]["messages"]), 3)

    def test_live_requests_keep_the_interview_and_feedback_separate(self):
        teacher, codes, group = self.group(1, budget=100)
        teacher.api("admin", {"mode": "update", "group": group, "name": "קבוצת ניסוי",
                              "quota": 50, "budget": 100, "stages": 7, "enabled": True})
        student = Client()
        student.api("login", {"code": codes[0]["code"]})
        requests = []

        def fake_provider(body, mode, _messages):
            payload = json.loads(body)
            content = json.loads(payload["input"])
            requests.append((mode, content))
            self.assertFalse(payload["store"])
            if mode == "chat":
                return "אני חושבת שאקרא לזה הרעש.", 100, 10, 0
            if mode == "opening":
                return "חשבתי על הרעש מאז שנפגשנו.", 100, 12, 0
            if mode == "feedback":
                return "משוב שנשאר מחוץ לשיחה", 80, 8, 0
            if mode == "hint":
                return "רמז שנשאר מחוץ לשיחה", 80, 8, 0
            return "משוב מכתב", 80, 8, 0

        with patch.object(server, "LIVE", True), patch.object(server, "call_model", side_effect=fake_provider):
            question = "איך היית קוראת לקול הזה?"
            for stage in (1, 2):
                student.action("start", stage)
                student.action("hint", stage)
                student.action("chat", stage, question)
                if stage == 1:
                    student.action("chat", stage, question)
                student.action("feedback", stage)
            student.action("letter", 3, "נועה, מה הרעש אומר לך?")
        openings = [data for mode, data in requests if mode == "opening"]
        self.assertEqual([len(data["history"]) for data in openings], [2])
        for opening in openings:
            self.assertIn("הרעש", str(opening))
            self.assertNotIn("מחוץ לשיחה", str(opening))
        repeated = [data for mode, data in requests if mode == "chat"][1]
        self.assertEqual([m["text"] for m in repeated["history"][0]["messages"]].count(question), 2)
        mode, data = requests[-1]
        self.assertEqual(mode, "letter")
        self.assertEqual(len(data["history"]), 2)
        self.assertIn("מה הרעש אומר", data["draft"])


if __name__ == "__main__":
    unittest.main()



