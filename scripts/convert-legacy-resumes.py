#!/usr/bin/env python3
"""Convert legacy Reshare canonical resume_json rows to Magic ResumeData.

Idempotent: rows already holding ResumeData (has "basic", no "basics") are
skipped. The original canonical JSON is preserved under "_legacyCanonical"
inside the converted document so the conversion is reversible; a full D1
backup must still be taken before running with --apply.

Usage:
  CF_ACCOUNT_ID=... CF_API_TOKEN=... D1_ID=... \
    python3 scripts/convert-legacy-resumes.py [--apply]
Without --apply it only reports what would change.
"""
import json
import os
import sys
import urllib.request

ACCOUNT = os.environ["CF_ACCOUNT_ID"]
TOKEN = os.environ["CF_API_TOKEN"]
DB = os.environ["D1_ID"]
APPLY = "--apply" in sys.argv

MENU_SECTIONS = [
    {"id": "basic", "title": "基本信息", "icon": "👤", "enabled": True, "order": 0},
    {"id": "skills", "title": "专业技能", "icon": "⚡", "enabled": True, "order": 1},
    {"id": "experience", "title": "工作经验", "icon": "💼", "enabled": True, "order": 2},
    {"id": "projects", "title": "项目经历", "icon": "🚀", "enabled": True, "order": 3},
    {"id": "education", "title": "教育经历", "icon": "🎓", "enabled": True, "order": 4},
]
GLOBAL_SETTINGS = {
    "baseFontSize": 16, "pagePadding": 32, "paragraphSpacing": 12,
    "lineHeight": 1.5, "sectionSpacing": 10, "headerSize": 18,
    "subheaderSize": 16, "useIconMode": True, "themeColor": "#000000",
    "centerSubtitle": True,
}
PHOTO_CONFIG = {"width": 90, "height": 120, "aspectRatio": "1:1",
                "borderRadius": "none", "customBorderRadius": 0, "visible": True}
ICONS = {"email": "Mail", "phone": "Phone", "birthDate": "CalendarRange",
         "employementStatus": "Briefcase", "location": "MapPin"}
FIELD_ORDER = [
    {"id": "1", "key": "name", "label": "姓名", "type": "text", "visible": True},
    {"id": "2", "key": "title", "label": "职位", "type": "text", "visible": True},
    {"id": "3", "key": "email", "label": "邮箱", "type": "text", "visible": True},
    {"id": "4", "key": "phone", "label": "电话", "type": "text", "visible": True},
    {"id": "5", "key": "location", "label": "地点", "type": "text", "visible": True},
    {"id": "6", "key": "birthDate", "label": "出生日期", "type": "date", "visible": True},
    {"id": "7", "key": "employementStatus", "label": "求职状态", "type": "text", "visible": True},
]


def query(sql, params=None):
    body = {"sql": sql}
    if params:
        body["params"] = params
    req = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT}/d1/database/{DB}/query",
        data=json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + TOKEN, "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.load(resp)
    if not data.get("success"):
        raise RuntimeError(f"D1 query failed: {data.get('errors')}")
    return data["result"][0]["results"]


def points_html(points):
    pts = [p for p in (points or []) if p]
    if not pts:
        return ""
    items = "".join(f"<li>{str(p).replace('<', '&lt;')}</li>" for p in pts)
    return f"<ul>{items}</ul>"


def convert(row_id, canonical, presentation):
    extra = (canonical.get("extras") or {}).get("mofang") or {}
    b = canonical.get("basics") or {}
    basic_extra = extra.get("basic") or {}
    layout = (presentation or {}).get("layout") or "classic"
    template_id = extra.get("templateId") or (
        layout if layout in {"classic", "modern", "left-right", "timeline",
                             "minimalist", "elegant", "creative", "editorial",
                             "swiss"} else "classic")
    education = []
    for i, e in enumerate(canonical.get("education") or []):
        parts = str(e.get("time") or "").split(" – ")
        education.append({
            "id": str(i + 1), "school": e.get("school", ""),
            "major": e.get("major", ""), "degree": e.get("degree", ""),
            "startDate": parts[0] if parts else "",
            "endDate": parts[1] if len(parts) > 1 else "",
            "visible": True, "gpa": "", "logo": "",
            "description": points_html(e.get("points")),
        })
    return {
        "id": row_id,
        "title": extra.get("title") or b.get("headline") or b.get("name") or "简历",
        "templateId": template_id,
        "basic": {
            **basic_extra,
            "name": b.get("name", ""), "title": b.get("headline", ""),
            "email": b.get("email", ""), "phone": b.get("phone", ""),
            "location": b.get("location", ""), "photo": b.get("avatar", ""),
            "birthDate": b.get("birthDate", ""),
            "employementStatus": b.get("employmentStatus", ""),
            "icons": basic_extra.get("icons") or ICONS,
            "photoConfig": basic_extra.get("photoConfig") or PHOTO_CONFIG,
            "fieldOrder": basic_extra.get("fieldOrder") or FIELD_ORDER,
            "customFields": (basic_extra.get("customFields") or []) + [
                {"id": f"link-{i}", "label": link.get("label") or link.get("url", ""),
                 "value": link.get("url", ""), "icon": "Globe", "visible": True}
                for i, link in enumerate(canonical.get("links") or [])
                if isinstance(link, dict) and link.get("url")],
            "githubKey": basic_extra.get("githubKey", ""),
            "githubUseName": basic_extra.get("githubUseName", ""),
            "githubContributionsVisible": bool(basic_extra.get("githubContributionsVisible")),
        },
        "education": education,
        "experience": [{
            "id": str(i + 1), "company": e.get("org", ""),
            "position": e.get("role", ""), "date": e.get("time", ""),
            "details": points_html(e.get("points")), "visible": True, "logo": "",
        } for i, e in enumerate(canonical.get("experience") or [])],
        "projects": [{
            "id": str(i + 1), "name": p.get("name", ""), "role": p.get("role", ""),
            "date": p.get("time", ""), "description": points_html(p.get("points")),
            "visible": True, "link": p.get("url", ""), "linkLabel": p.get("url", ""),
        } for i, p in enumerate(canonical.get("projects") or [])],
        "skillContent": extra.get("skillContent") or points_html(canonical.get("skills")),
        "selfEvaluationContent": extra.get("selfEvaluationContent") or b.get("summary", ""),
        "certificates": extra.get("certificates") or [
            {"id": str(i + 1), "url": "", "name": name}
            for i, name in enumerate(canonical.get("certifications") or [])],
        "publications": canonical.get("publications") or [],
        "menuSections": extra.get("menuSections") or MENU_SECTIONS,
        "globalSettings": extra.get("globalSettings") or GLOBAL_SETTINGS,
        "customData": extra.get("customData") or {},
        "activeSection": "basic",
        "_legacyCanonical": canonical,
    }


def main():
    rows = query("SELECT id, resume_json, presentation_json FROM resumes")
    print(f"resumes total={len(rows)} apply={APPLY}")
    changed = 0
    for row in rows:
        data = json.loads(row["resume_json"])
        if "basic" in data and "basics" not in data:
            print(f"skip {row['id']} already ResumeData")
            continue
        presentation = json.loads(row["presentation_json"] or "{}")
        converted = convert(row["id"], data, presentation)
        # Integrity: every non-empty canonical basics value must survive.
        for key, val in (data.get("basics") or {}).items():
            if val and val not in json.dumps(converted, ensure_ascii=False):
                raise RuntimeError(f"{row['id']} lost basics.{key}")
        print(f"convert {row['id']} title={converted['title']!r} "
              f"template={converted['templateId']} "
              f"exp={len(converted['experience'])} edu={len(converted['education'])}")
        changed += 1
        if APPLY:
            query(
                "UPDATE resumes SET resume_json = ?, presentation_json = ?, "
                "revision = revision + 1 WHERE id = ?",
                [json.dumps(converted, ensure_ascii=False),
                 json.dumps({"templateId": converted["templateId"]}),
                 row["id"]],
            )
    print(f"changed={changed}")
    if APPLY:
        verify = query("SELECT id, resume_json FROM resumes")
        for row in verify:
            data = json.loads(row["resume_json"])
            assert "basic" in data and data.get("id") == row["id"], row["id"]
        print(f"verify ok rows={len(verify)}")


if __name__ == "__main__":
    main()
