"""Sydney optional sync API and public AI recharge intake forms."""

from __future__ import annotations

import json
import base64
import binascii
import os
import secrets
import sqlite3
import hashlib
import time
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field


DATA_DIR = Path(os.environ.get("SYDNEY_CLOUD_DATA", Path(__file__).parent / "data"))
DB_PATH = DATA_DIR / "sydney-cloud.db"
DATA_DIR.mkdir(parents=True, exist_ok=True)
API_TOKEN = os.environ.get("SYDNEY_CLOUD_TOKEN", "").strip()

app = FastAPI(title="Sydney Cloud Sync", version="0.1.0")


def require_token(authorization: str = Header(default="")) -> None:
    """采集数据含窗口标题和文件路径：没配 SYDNEY_CLOUD_TOKEN 时数据接口一律不开放。"""
    if not API_TOKEN:
        raise HTTPException(status_code=503, detail="SYDNEY_CLOUD_TOKEN is not configured")
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not secrets.compare_digest(token.strip(), API_TOKEN):
        raise HTTPException(status_code=401, detail="invalid token", headers={"WWW-Authenticate": "Bearer"})


class Event(BaseModel):
    client_id: str = Field(default="desktop")
    created_at: str | None = None
    app_name: str = ""
    window_title: str = ""
    kind: str = "manual"
    note: str = ""
    file_path: str = ""
    screenshot_path: str = ""
    duration_seconds: int = 0
    status: str = "pending"
    value_score: int = 0
    summary: str = ""
    category: str = "个人成长"
    source: str = "desktop"


class IntakeField(BaseModel):
    id: str = Field(min_length=1, max_length=48, pattern=r"^[a-zA-Z0-9_-]+$")
    label: str = Field(min_length=1, max_length=80)
    type: str = Field(default="text", pattern=r"^(text|textarea|email|phone|select)$")
    required: bool = False
    options: list[str] = Field(default_factory=list, max_length=30)


class IntakeFormInput(BaseModel):
    title: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=1000)
    announcement: str | None = Field(default=None, max_length=4000)
    announcement_images: list[str] | None = Field(default=None, max_length=3)
    fields: list[IntakeField] = Field(min_length=1, max_length=20)


class IntakeSubmissionInput(BaseModel):
    answers: dict[str, str] = Field(default_factory=dict)
    website: str = ""
    field_version: str | None = None


class IntakeSubmissionUpdate(BaseModel):
    answers: dict[str, str]


def connection() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("""CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, created_at TEXT NOT NULL,
        payload TEXT NOT NULL)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS intake_forms (
        id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL, description TEXT NOT NULL, fields_json TEXT NOT NULL,
        created_at TEXT NOT NULL)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS intake_submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, form_id INTEGER NOT NULL,
        submitted_at TEXT NOT NULL, answers_json TEXT NOT NULL,
        FOREIGN KEY(form_id) REFERENCES intake_forms(id))""")
    conn.execute("""CREATE TABLE IF NOT EXISTS intake_submission_fields (
        submission_id INTEGER PRIMARY KEY, labels_json TEXT NOT NULL,
        FOREIGN KEY(submission_id) REFERENCES intake_submissions(id))""")
    conn.execute("""CREATE TABLE IF NOT EXISTS intake_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL,
        description TEXT NOT NULL, fields_json TEXT NOT NULL)""")
    return conn


def migrate_intake_announcements() -> None:
    with closing(connection()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        for table in ("intake_forms", "intake_templates"):
            columns = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}
            if "announcement" not in columns:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN announcement TEXT NOT NULL DEFAULT ''")
            if "announcement_images_json" not in columns:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN announcement_images_json TEXT NOT NULL DEFAULT '[]'")


migrate_intake_announcements()


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "sydney-cloud-sync"}


@app.post("/events", dependencies=[Depends(require_token)])
def create_event(event: Event) -> dict[str, Any]:
    payload = event.model_dump()
    payload["created_at"] = payload["created_at"] or datetime.now(timezone.utc).isoformat()
    with closing(connection()) as conn, conn:
        cursor = conn.execute("INSERT INTO events(client_id, created_at, payload) VALUES (?, ?, ?)", (event.client_id, payload["created_at"], json.dumps(payload, ensure_ascii=False)))
        return {"id": cursor.lastrowid, "created_at": payload["created_at"]}


@app.post("/sync", dependencies=[Depends(require_token)])
def sync_events(events: list[Event]) -> dict[str, int]:
    for event in events:
        create_event(event)
    return {"accepted": len(events)}


@app.get("/events", dependencies=[Depends(require_token)])
def list_events(client_id: str = "desktop", limit: int = 100) -> list[dict[str, Any]]:
    if limit < 1 or limit > 500:
        raise HTTPException(status_code=400, detail="limit must be between 1 and 500")
    with closing(connection()) as conn:
        rows = conn.execute("SELECT payload FROM events WHERE client_id = ? ORDER BY id DESC LIMIT ?", (client_id, limit)).fetchall()
    return [json.loads(row["payload"]) for row in rows]


def admin_form(row: sqlite3.Row, base_url: str) -> dict[str, Any]:
    with closing(connection()) as conn:
        count = conn.execute("SELECT COUNT(*) AS count FROM intake_submissions WHERE form_id = ?", (row["id"],)).fetchone()["count"]
    return {
        "id": row["id"],
        "slug": row["slug"],
        "title": row["title"],
        "description": row["description"],
        "announcement": row["announcement"],
        "announcement_images": json.loads(row["announcement_images_json"]),
        "fields": json.loads(row["fields_json"]),
        "created_at": row["created_at"],
        "submission_count": count,
        "share_url": f"{base_url.rstrip('/')}/intake/{row['slug']}",
    }


def public_form(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "slug": row["slug"],
        "title": row["title"],
        "description": row["description"],
        "announcement": row["announcement"],
        "announcement_images": json.loads(row["announcement_images_json"]),
        "fields": json.loads(row["fields_json"]),
        "field_version": field_version(row),
    }


def public_base_url(request: Request) -> str:
    configured = os.environ.get("SYDNEY_CLOUD_PUBLIC_URL", "").strip()
    return configured.rstrip("/") or str(request.base_url).rstrip("/")


def form_row(conn: sqlite3.Connection, slug: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM intake_forms WHERE slug = ?", (slug,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="form not found")
    return row


def validated_fields(form: IntakeFormInput) -> str:
    if not form.title.strip():
        raise HTTPException(status_code=400, detail="请填写表单名称")
    fields = [item.model_dump() for item in form.fields]
    ids = [item["id"] for item in fields]
    if len(ids) != len(set(ids)):
        raise HTTPException(status_code=400, detail="field ids must be unique")
    for item in fields:
        item["label"] = item["label"].strip()
        if not item["label"]:
            raise HTTPException(status_code=400, detail="请填写字段名称")
        item["options"] = [option.strip()[:120] for option in item["options"] if option.strip()][:30]
        if item["type"] == "select" and not item["options"]:
            raise HTTPException(status_code=400, detail=f"请为「{item['label']}」填写下拉选项")
    return json.dumps(fields, ensure_ascii=False)


def validated_announcement_images(form: IntakeFormInput) -> str | None:
    if form.announcement_images is None:
        return None
    for image in form.announcement_images:
        prefix = "data:image/jpeg;base64,"
        if not image.startswith(prefix) or len(image) > 123000:
            raise HTTPException(status_code=400, detail="公告图片格式或大小不正确")
        try:
            data = base64.b64decode(image[len(prefix):], validate=True)
        except (ValueError, binascii.Error):
            raise HTTPException(status_code=400, detail="公告图片格式不正确")
        if len(data) > 90 * 1024 or not data.startswith(b"\xff\xd8\xff") or not data.endswith(b"\xff\xd9"):
            raise HTTPException(status_code=400, detail="公告图片格式或大小不正确")
    return json.dumps(form.announcement_images)


def field_labels(fields_json: str) -> str:
    return json.dumps({field["id"]: field["label"] for field in json.loads(fields_json)}, ensure_ascii=False)


def field_version(row: sqlite3.Row) -> str:
    return hashlib.sha256(row["fields_json"].encode()).hexdigest()


def admin_template(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "description": row["description"],
        "announcement": row["announcement"],
        "announcement_images": json.loads(row["announcement_images_json"]),
        "fields": json.loads(row["fields_json"]),
    }


@app.get("/intake/admin/templates", dependencies=[Depends(require_token)])
def list_intake_templates() -> list[dict[str, Any]]:
    with closing(connection()) as conn:
        rows = conn.execute("SELECT * FROM intake_templates ORDER BY id DESC").fetchall()
    return [admin_template(row) for row in rows]


@app.post("/intake/admin/templates", dependencies=[Depends(require_token)])
@app.put("/intake/admin/templates/{template_id}", dependencies=[Depends(require_token)])
def save_intake_template(form: IntakeFormInput, template_id: int | None = None) -> dict[str, Any]:
    values = (form.title.strip(), form.description.strip(), validated_fields(form))
    images = validated_announcement_images(form)
    with closing(connection()) as conn, conn:
        if template_id is None:
            cursor = conn.execute("INSERT INTO intake_templates(title, description, fields_json, announcement, announcement_images_json) VALUES (?, ?, ?, ?, ?)", (*values, (form.announcement or "").strip(), images or "[]"))
            template_id = cursor.lastrowid
        else:
            cursor = conn.execute(
                "UPDATE intake_templates SET title = ?, description = ?, fields_json = ?, announcement = COALESCE(?, announcement), announcement_images_json = COALESCE(?, announcement_images_json) WHERE id = ?",
                (*values, form.announcement.strip() if form.announcement is not None else None, images, template_id),
            )
            if cursor.rowcount == 0:
                raise HTTPException(status_code=404, detail="模板未找到")
        row = conn.execute("SELECT * FROM intake_templates WHERE id = ?", (template_id,)).fetchone()
        return admin_template(row)


@app.delete("/intake/admin/templates/{template_id}", dependencies=[Depends(require_token)])
def delete_intake_template(template_id: int) -> dict[str, bool]:
    with closing(connection()) as conn, conn:
        cursor = conn.execute("DELETE FROM intake_templates WHERE id = ?", (template_id,))
        if cursor.rowcount == 0:
            raise HTTPException(status_code=404, detail="模板未找到")
    return {"deleted": True}


@app.post("/intake/forms", dependencies=[Depends(require_token)])
def create_intake_form(form: IntakeFormInput, request: Request) -> dict[str, Any]:
    fields_json = validated_fields(form)
    images = validated_announcement_images(form)
    slug = secrets.token_urlsafe(9).replace("-", "").replace("_", "")
    now = datetime.now(timezone.utc).isoformat()
    with closing(connection()) as conn, conn:
        cursor = conn.execute(
            "INSERT INTO intake_forms(slug, title, description, fields_json, created_at, announcement, announcement_images_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (slug, form.title.strip(), form.description.strip(), fields_json, now, (form.announcement or "").strip(), images or "[]"),
        )
        row = conn.execute("SELECT * FROM intake_forms WHERE id = ?", (cursor.lastrowid,)).fetchone()
    return admin_form(row, public_base_url(request))


@app.put("/intake/forms/{slug}", dependencies=[Depends(require_token)])
def update_intake_form(slug: str, form: IntakeFormInput, request: Request) -> dict[str, Any]:
    fields_json = validated_fields(form)
    images = validated_announcement_images(form)
    with closing(connection()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        previous = form_row(conn, slug)
        if previous["fields_json"] != fields_json:
            conn.execute(
                """INSERT OR IGNORE INTO intake_submission_fields(submission_id, labels_json)
                   SELECT id, ? FROM intake_submissions WHERE form_id = ?""",
                (field_labels(previous["fields_json"]), previous["id"]),
            )
        conn.execute(
            "UPDATE intake_forms SET title = ?, description = ?, fields_json = ?, announcement = COALESCE(?, announcement), announcement_images_json = COALESCE(?, announcement_images_json) WHERE id = ?",
            (form.title.strip(), form.description.strip(), fields_json, form.announcement.strip() if form.announcement is not None else None, images, previous["id"]),
        )
        row = form_row(conn, slug)
    return admin_form(row, public_base_url(request))


@app.get("/intake/forms", dependencies=[Depends(require_token)])
def list_intake_forms(request: Request) -> list[dict[str, Any]]:
    with closing(connection()) as conn:
        rows = conn.execute("SELECT * FROM intake_forms ORDER BY id DESC").fetchall()
    return [admin_form(row, public_base_url(request)) for row in rows]


@app.delete("/intake/forms/{slug}", dependencies=[Depends(require_token)])
def delete_intake_form(slug: str) -> dict[str, bool]:
    with closing(connection()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        row = form_row(conn, slug)
        conn.execute(
            "DELETE FROM intake_submission_fields WHERE submission_id IN (SELECT id FROM intake_submissions WHERE form_id = ?)",
            (row["id"],),
        )
        conn.execute("DELETE FROM intake_submissions WHERE form_id = ?", (row["id"],))
        conn.execute("DELETE FROM intake_forms WHERE id = ?", (row["id"],))
    return {"deleted": True}


INTAKE_SUBMISSION_SELECT = """
    SELECT submission.id, submission.submitted_at, submission.answers_json, snapshot.labels_json
    FROM intake_submissions AS submission
    LEFT JOIN intake_submission_fields AS snapshot ON snapshot.submission_id = submission.id
    WHERE submission.form_id = ?
"""


def admin_submission(item: sqlite3.Row, form: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": item["id"],
        "form_slug": form["slug"],
        "submitted_at": item["submitted_at"],
        "answers": json.loads(item["answers_json"]),
        "field_labels": json.loads(item["labels_json"] or field_labels(form["fields_json"])),
    }


@app.get("/intake/forms/{slug}/submissions", dependencies=[Depends(require_token)])
def list_intake_submissions(slug: str) -> list[dict[str, Any]]:
    with closing(connection()) as conn, conn:
        conn.execute("BEGIN")
        row = form_row(conn, slug)
        rows = conn.execute(INTAKE_SUBMISSION_SELECT + "ORDER BY submission.id DESC", (row["id"],)).fetchall()
    return [admin_submission(item, row) for item in rows]


@app.put("/intake/forms/{slug}/submissions/{submission_id}", dependencies=[Depends(require_token)])
def update_intake_submission(slug: str, submission_id: int, submission: IntakeSubmissionUpdate) -> dict[str, Any]:
    with closing(connection()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        form = form_row(conn, slug)
        identity = (form["id"], submission_id)
        item = conn.execute(INTAKE_SUBMISSION_SELECT + "AND submission.id = ?", identity).fetchone()
        if not item:
            raise HTTPException(status_code=404, detail="提交记录未找到")
        record = admin_submission(item, form)
        if submission.answers.keys() != record["answers"].keys():
            raise HTTPException(status_code=400, detail="请保留这条记录的原有字段")
        if any(len(value) > 4000 for value in submission.answers.values()):
            raise HTTPException(status_code=400, detail="每个字段最多填写 4000 个字符")
        conn.execute(
            "UPDATE intake_submissions SET answers_json = ? WHERE form_id = ? AND id = ?",
            (json.dumps(submission.answers, ensure_ascii=False), *identity),
        )
        return {**record, "answers": submission.answers}


@app.get("/intake/public/forms/{slug}")
def get_public_intake_form(slug: str) -> dict[str, Any]:
    with closing(connection()) as conn:
        return public_form(form_row(conn, slug))


_recent_public_submissions: dict[str, list[float]] = {}


@app.post("/intake/public/forms/{slug}/submissions")
def create_public_intake_submission(slug: str, submission: IntakeSubmissionInput, request: Request) -> dict[str, Any]:
    if submission.website.strip():
        return {"accepted": True}
    now = time.time()
    client = request.client.host if request.client else "unknown"
    fingerprint = hashlib.sha256(f"{client}:{slug}".encode()).hexdigest()
    recent = [stamp for stamp in _recent_public_submissions.get(fingerprint, []) if now - stamp < 60]
    if len(recent) >= 5:
        raise HTTPException(status_code=429, detail="提交太频繁，请稍后再试")
    _recent_public_submissions[fingerprint] = [*recent, now]
    submitted_at = datetime.now(timezone.utc).isoformat()
    with closing(connection()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        row = form_row(conn, slug)
        if submission.field_version is not None and submission.field_version != field_version(row):
            raise HTTPException(status_code=409, detail="表单字段已更新，请刷新页面后重新填写")
        answers: dict[str, str] = {}
        for field in json.loads(row["fields_json"]):
            field_id = field["id"]
            value = submission.answers.get(field_id, "").strip()[:4000]
            if field["required"] and not value:
                raise HTTPException(status_code=400, detail=f"请填写：{field['label']}")
            if field["type"] == "email" and value and ("@" not in value or len(value) > 254):
                raise HTTPException(status_code=400, detail=f"{field['label']}格式不正确")
            if field["type"] == "select" and value and value not in field["options"]:
                raise HTTPException(status_code=400, detail=f"{field['label']}选项不正确")
            answers[field_id] = value
        cursor = conn.execute(
            "INSERT INTO intake_submissions(form_id, submitted_at, answers_json) VALUES (?, ?, ?)",
            (row["id"], submitted_at, json.dumps(answers, ensure_ascii=False)),
        )
    return {"accepted": True, "id": cursor.lastrowid}


@app.get("/intake/{slug}", response_class=HTMLResponse)
def intake_page(slug: str) -> str:
    with closing(connection()) as conn:
        form_row(conn, slug)
    safe_slug = json.dumps(slug)
    return f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>信息填写</title><style>
:root {{ color-scheme:light; font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif; color:#20352d; background:#edf5ef; }}
* {{ box-sizing:border-box }} body {{ margin:0; min-height:100vh; padding:32px 16px; display:grid; place-items:start center; }}
main {{ width:min(680px,100%); padding:28px; border:1px solid #d5e4d9; border-radius:16px; background:#fff; box-shadow:0 16px 45px #21402c18; }}
h1 {{ margin:0; font-size:25px; line-height:1.3 }} #description {{ margin:10px 0 24px; color:#60756a; line-height:1.6; white-space:pre-wrap }}
.announcement {{ margin:0 0 24px; padding:15px 17px; border:1px solid #d3e5d7; border-radius:10px; background:#f2f8f3; color:#284c36; }}
.announcement h2 {{ margin:0 0 6px; font-size:14px; }} .announcement p {{ margin:0; font-size:14px; line-height:1.65; white-space:pre-wrap; overflow-wrap:anywhere; }}
.announcement img {{ display:block; max-width:100%; height:auto; margin-top:12px; border-radius:8px; }}
form {{ display:grid; gap:18px }} label {{ display:grid; gap:7px; color:#314d40; font-size:14px; font-weight:600 }}
input,textarea,select {{ width:100%; padding:11px 12px; border:1px solid #b9cdbf; border-radius:8px; background:#fff; color:inherit; font:inherit; }}
textarea {{ min-height:110px; resize:vertical }} input:focus,textarea:focus,select:focus {{ outline:3px solid #78b79855; border-color:#3e9162 }}
.required {{ color:#c76838 }} button {{ border:0; border-radius:8px; padding:12px 16px; background:#327b55; color:#fff; font:600 14px inherit; cursor:pointer }} button:disabled {{ opacity:.6; cursor:wait }}
#message {{ min-height:22px; margin:2px 0 0; color:#507263; line-height:1.5 }} .error {{ color:#b44735 !important }}
.hint {{ margin-top:22px; color:#8a9a91; font-size:12px; text-align:center }}
</style></head><body><main><h1 id="title">正在加载…</h1><p id="description"></p><section class="announcement" id="announcement" hidden><h2>公告</h2><p id="announcement-content"></p><div id="announcement-images"></div></section><form id="form"></form><p id="message" role="status"></p><p class="hint">请确认信息无误后提交，提交后由工作人员处理。</p></main>
<script>
const slug={safe_slug}, form=document.getElementById("form"), message=document.getElementById("message");
let fieldVersion;
function field(item) {{
  const label=document.createElement("label"); label.textContent=item.label+(item.required?" *":"");
  const input=item.type==="textarea"?document.createElement("textarea"):item.type==="select"?document.createElement("select"):document.createElement("input");
  input.name=item.id; input.required=item.required; input.autocomplete="off";
  if(item.type==="email") input.type="email"; if(item.type==="phone") input.type="tel";
  if(item.type==="select") {{ const blank=document.createElement("option"); blank.value=""; blank.textContent="请选择"; input.append(blank); (item.options||[]).forEach(value=>{{const option=document.createElement("option");option.value=value;option.textContent=value;input.append(option)}}); }}
  label.append(input); return label;
}}
async function load() {{ const response=await fetch("/intake/public/forms/"+encodeURIComponent(slug)); if(!response.ok) throw Error("表单不存在或已失效"); const data=await response.json(); fieldVersion=data.field_version; document.title=data.title; document.getElementById("title").textContent=data.title; document.getElementById("description").textContent=data.description||"请填写以下信息"; document.getElementById("announcement-content").textContent=data.announcement||""; const images=data.announcement_images||[]; document.getElementById("announcement").hidden=!data.announcement&&!images.length; images.forEach((src,index)=>{{const image=document.createElement("img");image.src=src;image.alt="公告图片 "+(index+1);document.getElementById("announcement-images").append(image)}}); data.fields.forEach(item=>form.append(field(item))); const submit=document.createElement("button"); submit.type="submit"; submit.textContent="提交信息"; form.append(submit); }}
form.addEventListener("submit",async(event)=>{{event.preventDefault(); const button=form.querySelector("button"); button.disabled=true; message.className=""; message.textContent="正在提交…"; const answers=Object.fromEntries(new FormData(form)); try {{ const response=await fetch("/intake/public/forms/"+encodeURIComponent(slug)+"/submissions",{{method:"POST",headers:{{"Content-Type":"application/json"}},body:JSON.stringify({{answers,website:"",field_version:fieldVersion}})}}); const data=await response.json(); if(!response.ok) throw Error(data.detail||"提交失败"); form.replaceChildren(); message.textContent="已提交，感谢你的填写。"; }} catch(error) {{ button.disabled=false; message.className="error"; message.textContent=error.message||"提交失败，请稍后重试"; }} }});
load().catch(error=>{{message.className="error"; message.textContent=error.message||"表单加载失败";}});
</script></body></html>"""


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.environ.get("SYDNEY_CLOUD_HOST", "127.0.0.1"), port=int(os.environ.get("SYDNEY_CLOUD_PORT", "8000")))
