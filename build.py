"""요율표 엑셀 → 모바일 검색용 HTML 변환.

사용법: 이 폴더에 새 요율표 엑셀(.xlsx)을 넣고 `python build.py` 실행.
가장 최근에 수정된 엑셀 파일을 읽어 요율표.html(Artifact용)과 pwa/data.json(PWA용)을 만든다.

엑셀 양식은 아래 COL 참고(2026-11 '이음 11월' 양식부터). 엑셀의 자사생산 여부 값은 쓰지 않고, I열 보험코드로 Druginform 서버 DB를 읽기 전용으로
조회해 자체생산/위탁생산(위탁업체명) 값으로 바꿔 넣는다. 서버에 접속할 수 없으면 직전에
받아둔 druginform_mfg.json 을 쓴다.

포장정보(의약품안전나라 제품정보의 '포장정보'와 같은 값)는 식약처 제품허가 상세 공공 API의
PACK_UNIT을 보험코드로 맞춰 넣는다. 전체 조회가 10분 남짓 걸려서 새 엑셀이 들어왔을 때만
다시 받고(druginform_pack.json 이 엑셀보다 오래됐을 때), 평소에는 저장된 사본을 쓴다.
API 키는 Druginform 서버의 것을 서버에서 읽어 쓰기만 한다(이 PC의 키는 미등록 상태).
"""
import os
import sys
import json
import re
import subprocess
from datetime import datetime
from pathlib import Path

import openpyxl

HERE = Path(__file__).parent
TEMPLATE = HERE / "template.html"
OUT = HERE / "요율표.html"
MFG_CACHE = HERE / "druginform_mfg.json"
PACK_CACHE = HERE / "druginform_pack.json"
USE_CACHE = HERE / "druginform_use.json"
SEQ_CACHE = HERE / "druginform_seq.json"
USE_MAX_CHARS = 1200  # 용법용량이 이보다 길면 잘라서 "…(이하 생략)"
PWA_DATA = HERE / "pwa" / "data.json"
# 월별 자동 비교용 지난 자료(요율이 들어 있어 git에는 올리지 않음). 시험할 때는 RATE_SNAPSHOT_DIR 로 다른 폴더를 가리킨다.
SNAP_DIR = Path(os.environ.get("RATE_SNAPSHOT_DIR") or HERE / "snapshots")
SERVER = "root@1.234.80.8"

# 서버에서 실행할 읽기 전용 조회: 보험코드 → 위탁업체명(빈 문자열이면 자체생산).
# 아직 제조형태를 확인하지 못한 품목(mfg_checked_at NULL)은 넣지 않는다.
MFG_QUERY = r"""
import json, sqlite3
c = sqlite3.connect('file:/opt/drugapp/drugs.db?mode=ro', uri=True)
out = {}
# 허가취소 품목도 넣되(엑셀에는 아직 있어서 정보가 비면 안 됨), 같은 보험코드의 정상 품목이 있으면 그쪽이 이기게 취소 품목을 먼저 읽는다
for edi, cons, chk in c.execute("SELECT edi_code, consign_entp_name, mfg_checked_at FROM drugs WHERE edi_code != '' "
                                "ORDER BY (cancel_date IS NOT NULL AND cancel_date != '') DESC"):
    if not chk:
        continue
    for code in edi.split(','):
        if code.strip():
            out[code.strip()] = cons or ''
print(json.dumps(out, ensure_ascii=False))
"""

# 서버에서 실행할 읽기 전용 조회: 보험코드 → [식약처 품목번호, 같은 성분·함량 묶음의 대표 품목번호] (2026-12-30)
# 공급부족 탭이 Druginform 공개 목록(/supply)의 품목(?item=품목번호)과 묶음 링크(/same/대표품목번호)를 요율표 행과 짝짓는 데 쓴다.
# 대표 품목번호 = 같은 moiety_signature를 가진 판매 중 품목 중 가장 작은 번호(Druginform seo_pages.py의 /same 링크와 같은 규칙).
SEQ_QUERY = r"""
import json, sqlite3
c = sqlite3.connect('file:/opt/drugapp/drugs.db?mode=ro', uri=True)
LIVE = "(cancel_date IS NULL OR cancel_date = '')"
rep = dict(c.execute(f"SELECT moiety_signature, MIN(item_seq) FROM drugs WHERE {LIVE} AND moiety_signature IS NOT NULL GROUP BY moiety_signature"))
out = {}
for edi, seq, sig in c.execute("SELECT edi_code, item_seq, moiety_signature FROM drugs WHERE edi_code != '' "
                               "ORDER BY (cancel_date IS NOT NULL AND cancel_date != '') DESC"):
    for code in edi.split(','):
        if code.strip():
            out[code.strip()] = [seq, rep.get(sig, "") if sig else ""]
print(json.dumps(out, ensure_ascii=False))
"""

# 서버에서 실행할 읽기 전용 조회: 보험코드 → 용법용량·효능효과(Druginform 상세 화면과 같은 값: e약은요 → 없으면 허가 원문).
# 허가 원문에는 표가 HTML 태그째 들어 있어 글자만 남기고(칸은 " | ", 줄은 줄바꿈), 같은 문구가 많아 문구 목록 + 번호로 보낸다.
USE_QUERY = r"""
import html, json, re, sqlite3
MAX = __MAX__
def clean(t):
    t = re.sub(r"(?i)<br\s*/?>|</p>|</tr>|</li>|</h\d>", "\n", t)
    t = re.sub(r"(?i)</t[dh]>", " | ", t)
    t = html.unescape(re.sub(r"<[^>]+>", "", t))
    lines = [re.sub(r"[ 	 ]+", " ", l).strip(" |") for l in t.splitlines()]
    t = "\n".join(l for l in lines if l)
    return t if len(t) <= MAX else t[:MAX].rstrip() + "…(이하 생략)"
c = sqlite3.connect('file:/opt/drugapp/drugs.db?mode=ro', uri=True)
texts, index, out, eff = [], {}, {}, {}
def ref(raw):
    t = clean(raw) if raw else ""
    if not t:
        return None
    if t not in index:
        index[t] = len(texts); texts.append(t)
    return index[t]
for edi, a, b, e1, e2 in c.execute("SELECT edi_code, use_method, use_method_official, efficacy, efficacy_official FROM drugs "
                                   "WHERE edi_code != '' ORDER BY (cancel_date IS NOT NULL AND cancel_date != '') DESC"):
    u, f = ref(a or b), ref(e1 or e2)
    for code in edi.split(','):
        code = code.strip()
        if code and u is not None:
            out[code] = u
        if code and f is not None:
            eff[code] = f
print(json.dumps({"texts": texts, "map": out, "eff": eff}, ensure_ascii=False))
"""

# 서버에서 실행할 식약처 제품허가 상세 API 전체 조회: 보험코드 → 포장단위.
# Druginform의 kdrug 클라이언트와 .env(API 키)를 읽어 쓰기만 하고, 서버에 아무것도 저장하지 않는다.
# 목록 API(getDrugPrdtPrmsnInq)에는 PACK_UNIT이 없어서 상세 API를 페이지 단위로 받는다.
PACK_QUERY = r"""
import json, sys, time
from kdrug import KdrugClient
c = KdrugClient.from_env()
out, page = {}, 1
while True:
    for attempt in range(4):
        try:
            rows = c._fetch(c.product_endpoint, {"numOfRows": 100, "pageNo": page, "type": "json"}, "product")
            break
        except Exception as e:
            if attempt == 3:
                raise
            time.sleep(5)
    if not rows:
        break
    for r in rows:
        pack = (r.get("PACK_UNIT") or "").strip()
        if not pack:
            continue
        cancelled = bool(r.get("CANCEL_DATE"))
        for code in (r.get("EDI_CODE") or "").split(","):
            code = code.strip()
            if code and (code not in out or not cancelled):
                out[code] = pack
    if page % 50 == 0:
        print(f"  {page}페이지, 보험코드 {len(out):,}건", file=sys.stderr, flush=True)
    page += 1
    time.sleep(0.2)
print(json.dumps(out, ensure_ascii=False))
"""


def clean(v):
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    if isinstance(v, str):
        return re.sub(r"[ \t]+", " ", v).strip()
    return v


def clean_edi(v):
    """보험코드(H열). 엑셀에 숫자로 저장되면 앞자리 0이 빠지므로(051700030 → 51700030) 9자리로 되돌린다."""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    if isinstance(v, int):
        return f"{v:09d}"
    return clean(v)


def source_ym(src):
    """(연, 월). 월은 파일 이름의 'N월', 연도는 파일 수정 시각 기준
    (12월에 받은 '1월' 파일은 다음 해). 파일 이름에 'N월'이 없으면 수정한 달."""
    t = datetime.fromtimestamp(src.stat().st_mtime)
    m = re.search(r"(\d{1,2})월", src.stem)
    month = int(m.group(1)) if m else t.month
    year = t.year + (1 if month - t.month < -6 else -1 if month - t.month > 6 else 0)
    return year, month


def source_label(src):
    y, m = source_ym(src)
    return f"법인별 차이가 있을 수 있습니다. {y % 100}년 {m}월 기준"


def is_blank(row):
    return all(c in (None, "") for c in row)


# 엑셀 양식(2026-11 '이음 11월'부터): 첫 시트 머리글 행의 열 위치
# C 제약사명, E 제품명(품목명), F 성분, I 보험코드, J 약가, K 기본요율(0.37 = 37), P 대조의약품
COL = {"co": 2, "name": 4, "ing": 5, "grp": 7, "edi": 8, "price": 9, "rate": 10, "bio": 14, "orig": 15}


def to_num(v):
    """'1965'처럼 글자로 저장된 숫자는 숫자로. '-', '미정' 같은 글자는 그대로."""
    v = clean(v)
    if isinstance(v, str) and re.fullmatch(r"\d+(\.\d+)?", v):
        v = float(v)
        v = int(v) if v.is_integer() else v
    return v


def to_rate(v):
    """기본요율 0.37 → 37 (기존 앱과 같은 표시). 0.325 → 32.5"""
    v = to_num(v)
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        v = round(v * 100, 2)
        v = int(v) if float(v).is_integer() else v
    return v


def bio_label(v):
    """엑셀 O열(생동) → 화면에 보일 표시. 생동·비생동만 의미가 분명해 그대로 두고, 나머지('해당없음', '-' 등)는 비운다."""
    v = str(clean(v) or "")
    if v == "생동":
        return "생동"
    if v in ("비생동", "미생동"):
        return "비생동"
    if v.startswith("이화학적동등성"):
        return "이화학적동등성"
    if v == "최초등재":
        return "최초등재"
    return ""


def read_main(ws):
    """행 구조: [성분명, 코드(요율), 제약사명, 제조형태, 품목명, 약가, 오리지널(대조의약품), 보험코드].
    따로 (약효군(H열 효능명), 생동 표시)도 같은 순서로 돌려준다 - 뒤에 apply_lookups가 행 끝에 붙인다."""
    rows, extras, header_found = [], [], False
    for r in ws.iter_rows(values_only=True):
        r = list(r) + [None] * (16 - len(r))
        if not header_found:
            header_found = clean(r[COL["name"]]) == "제품명" and clean(r[COL["edi"]]) == "보험코드"
            continue
        if is_blank(r[:16]) or not clean(r[COL["name"]]):
            continue
        rows.append([
            clean(r[COL["ing"]]), to_rate(r[COL["rate"]]), clean(r[COL["co"]]), "",
            clean(r[COL["name"]]), to_num(r[COL["price"]]), clean(r[COL["orig"]]), clean_edi(r[COL["edi"]]),
        ])
        extras.append((str(clean(r[COL["grp"]]) or ""), bio_label(r[COL["bio"]])))
    # 머리글을 못 찾거나 행이 없으면 빈 요율표가 그대로 올라가므로 여기서 멈춘다
    if not header_found:
        raise SystemExit("첫 시트에서 E열 '제품명', I열 '보험코드'인 머리글 행을 찾지 못했습니다. 엑셀 첫 시트를 확인하세요.")
    if not rows:
        raise SystemExit("첫 시트 머리글 아래에 데이터가 없습니다. 엑셀 첫 시트를 확인하세요.")
    return rows, extras


def read_special(ws):
    """'9월 신제품 및 재출시' / '9월 요율변동' / '9월 약가변동' 같은 구역으로 나눈다."""
    sections, cur = [], None
    for r in ws.iter_rows(values_only=True):
        if is_blank(r):
            continue
        filled = [c for c in r if c not in (None, "")]
        # 구역 제목: A열 한 칸에만 글자가 있는 행 (예: "9월 요율변동")
        if len(filled) == 1 and isinstance(r[0], str) and r[0].strip():
            cur = {"title": clean(r[0]), "header": None, "cols": [], "rows": []}
            sections.append(cur)
        elif cur is not None and cur["header"] is None:
            # 머리글 중간에 빈 칸이 있어도 열이 밀리지 않게, 머리글이 있는 칸의 위치를 기억한다
            cur["cols"] = [i for i, c in enumerate(r) if c not in (None, "")]
            cur["header"] = [clean(r[i]) for i in cur["cols"]]
        elif cur is not None:
            cur["rows"].append([
                (clean_edi if name == "보험코드" else clean)(r[i] if i < len(r) else None)
                for i, name in zip(cur["cols"], cur["header"])
            ])
    # 특이사항 열은 웹페이지에 싣지 않는다
    for s in sections:
        s.pop("cols", None)
        if s["header"] and "특이사항" in s["header"]:
            i = s["header"].index("특이사항")
            s["header"].pop(i)
            for row in s["rows"]:
                del row[i:i + 1]
    return sections


def load_mfg():
    try:
        res = subprocess.run(["ssh", SERVER, "python3", "-"], input=MFG_QUERY, capture_output=True,
                             text=True, encoding="utf-8", timeout=120, check=True)
        mfg = json.loads(res.stdout)
        if len(mfg) < 1000:  # 평소 2만 건 넘음 - 비정상적으로 적으면 사본을 덮어쓰지 않는다
            raise ValueError(f"제조형태가 {len(mfg)}건뿐입니다")
        MFG_CACHE.write_text(json.dumps(mfg, ensure_ascii=False), encoding="utf-8")
        return mfg, "서버 DB"
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        if not MFG_CACHE.exists():
            raise SystemExit(f"Druginform 서버 DB 조회 실패, 저장된 사본도 없음: {e}")
        return json.loads(MFG_CACHE.read_text(encoding="utf-8")), f"저장된 사본(서버 조회 실패: {e})"


def load_seq():
    try:
        res = subprocess.run(["ssh", SERVER, "python3", "-"], input=SEQ_QUERY, capture_output=True,
                             text=True, encoding="utf-8", timeout=120, check=True)
        seq = json.loads(res.stdout)
        if len(seq) < 1000:
            raise ValueError(f"품목번호가 {len(seq)}건뿐입니다")
        SEQ_CACHE.write_text(json.dumps(seq, ensure_ascii=False), encoding="utf-8")
        return seq, "서버 DB"
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        if SEQ_CACHE.exists():
            return json.loads(SEQ_CACHE.read_text(encoding="utf-8")), f"저장된 사본(서버 조회 실패: {e})"
        print(f"품목번호 조회 실패, 공급부족 연결 없이 만듭니다: {e}")
        return {}, "없음"


def load_use():
    """용법용량·효능효과 - 제조형태처럼 매번 Druginform 서버 DB에서 새로 읽고, 안 되면 직전 사본.
    {"texts": 문구 목록, "map": 보험코드→용법용량 번호, "eff": 보험코드→효능효과 번호}"""
    try:
        res = subprocess.run(["ssh", SERVER, "python3", "-"], input=USE_QUERY.replace("__MAX__", str(USE_MAX_CHARS)),
                             capture_output=True, text=True, encoding="utf-8", timeout=300, check=True)
        use = json.loads(res.stdout)
        if len(use.get("map", {})) < 1000:
            raise ValueError(f"용법용량이 {len(use.get('map', {}))}건뿐입니다")
        USE_CACHE.write_text(json.dumps(use, ensure_ascii=False), encoding="utf-8")
        return use, "서버 DB"
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        if USE_CACHE.exists():
            return json.loads(USE_CACHE.read_text(encoding="utf-8")), f"저장된 사본(서버 조회 실패: {e})"
        print(f"용법용량 조회 실패, 용법용량 없이 만듭니다: {e}")
        return {"texts": [], "map": {}, "eff": {}}, "없음"


def load_pack(src):
    """새 엑셀이 들어왔을 때(사본이 엑셀보다 오래됐을 때)만 API로 다시 받는다."""
    if PACK_CACHE.exists() and PACK_CACHE.stat().st_mtime >= src.stat().st_mtime:
        return json.loads(PACK_CACHE.read_text(encoding="utf-8")), "저장된 사본"
    print("포장정보를 식약처 API에서 받는 중 (10분 남짓)...", flush=True)
    try:
        res = subprocess.run(["ssh", SERVER, "cd /opt/drugapp && venv/bin/python -"], input=PACK_QUERY,
                             stdout=subprocess.PIPE, stderr=sys.stderr, text=True, encoding="utf-8",
                             timeout=3600, check=True)
        pack = json.loads(res.stdout)
        if len(pack) < 1000:  # 평소 2만 건 넘음 - 비어 있는 결과를 사본으로 남기면 다음 엑셀까지 다시 안 받는다
            raise ValueError(f"포장정보가 {len(pack)}건뿐입니다")
        PACK_CACHE.write_text(json.dumps(pack, ensure_ascii=False), encoding="utf-8")
        return pack, "식약처 API"
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        if PACK_CACHE.exists():
            return json.loads(PACK_CACHE.read_text(encoding="utf-8")), f"이전 사본(API 조회 실패: {e})"
        print(f"포장정보 조회 실패, 포장정보 없이 만듭니다: {e}")
        return {}, "없음"


def edi_key(edi):
    # 'D628800250'처럼 앞에 D가 붙은 보험코드는 같은 품목의 다른 유통채널 행 - D를 떼고 찾는다
    code = str(edi).strip()
    if code[:1] in ("D", "d") and code[1:].isdigit():
        code = code[1:]
    return code


def mfg_label(mfg, edi):
    code = edi_key(edi)
    if code not in mfg:
        return ""
    return f"위탁생산 · {mfg[code]}" if mfg[code] else "자체생산"


def apply_lookups(mfg, pack, use, data, extras, seq=None):
    """D열 → 제조형태로 교체, 맨 끝에 포장정보·용법용량·효능효과(문구 번호) 열 추가.
    용법용량·효능효과 문구는 data["uses"] 목록에 한 번씩만 넣고 행에는 그 번호(-1 = 없음)만 둔다."""
    hit_mfg = hit_pack = hit_use = hit_eff = 0
    uses, use_pos = [], {}

    def use_ref(edi, field="map"):
        k = use.get(field, {}).get(edi_key(edi))
        if k is None:
            return -1
        if k not in use_pos:
            use_pos[k] = len(uses); uses.append(use["texts"][k])
        return use_pos[k]

    groups, group_pos = [], {}
    for r, (grp, bio) in zip(data["rows"], extras):
        r[3] = mfg_label(mfg, r[7])
        r.append(pack.get(edi_key(r[7]), ""))
        r.append(use_ref(r[7]))
        r.append(use_ref(r[7], "eff"))
        # 약효군은 이름 목록(data.groups)에 한 번씩만 두고 행에는 번호(-1 = 없음), 생동은 짧은 글자
        if grp and grp not in group_pos:
            group_pos[grp] = len(groups); groups.append(grp)
        r.append(group_pos.get(grp, -1))
        r.append(bio)
        # [13] 식약처 품목번호, [14] 같은 성분·함량 묶음의 대표 품목번호 (공급부족 탭 연결용, 없으면 "")
        r.extend((seq or {}).get(edi_key(r[7]), ["", ""]))
        hit_mfg += bool(r[3])
        hit_pack += bool(r[8])
        hit_use += r[9] >= 0
        hit_eff += r[10] >= 0
    for s in data["special"]:
        h = s["header"] or []
        if "보험코드" not in h:
            continue
        j = h.index("보험코드")
        if "생동/생산" in h:
            i = h.index("생동/생산")
            for r in s["rows"]:
                r[i] = mfg_label(mfg, r[j])
        h += ["포장", "용법용량", "효능효과"]
        for r in s["rows"]:
            r.append(pack.get(edi_key(r[j]), ""))
            r.append(use_ref(r[j]))
            r.append(use_ref(r[j], "eff"))
    data["uses"] = uses
    data["groups"] = groups
    return hit_mfg, hit_pack, hit_use, hit_eff


def row_keys(rows):
    """행마다 겹치지 않는 열쇠: 보험코드|제약사|품목명 (완전히 같은 행은 #2, #3…). 앱의 즐겨찾기 열쇠와 같은 규칙."""
    seen, keys = {}, []
    for r in rows:
        base = f"{r[7]}|{r[2]}|{r[4]}"
        n = seen.get(base, 0) + 1
        seen[base] = n
        keys.append(base if n == 1 else f"{base}#{n}")
    return keys


def compare_with_previous(rows, ym):
    """지난달 자료(snapshots/YYYY-MM.json)와 비교해 신규·요율 변동·약가 변동·빠진 품목을 만든다.
    이번 달 자료를 같은 폴더에 저장해 다음 달 비교에 쓴다. 지난달 자료가 없으면 None."""
    SNAP_DIR.mkdir(exist_ok=True)
    keys = row_keys(rows)
    cur = {k: [r[1], r[5], r[4], r[2]] for k, r in zip(keys, rows)}
    prev_files = sorted(f for f in SNAP_DIR.glob("*.json") if f.stem < f"{ym[0]}-{ym[1]:02d}")
    diff = None
    if prev_files:
        prev_data = json.loads(prev_files[-1].read_text(encoding="utf-8"))
        prev = prev_data["items"]
        isnum = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
        new, up, down, price, gone = [], [], [], [], []
        for i, k in enumerate(keys):
            if k not in prev:
                new.append(i)
                continue
            pr, pp = prev[k][0], prev[k][1]
            if isnum(pr) and isnum(rows[i][1]) and pr != rows[i][1]:
                (up if rows[i][1] > pr else down).append([i, pr])
            if isnum(pp) and isnum(rows[i][5]) and pp != rows[i][5]:
                price.append([i, pp])
        for k, v in prev.items():
            if k not in cur:
                gone.append([v[2], v[3], v[0]])
        diff = {"label": prev_data.get("title", ""), "new": new, "up": up, "down": down, "price": price, "gone": gone}
    (SNAP_DIR / f"{ym[0]}-{ym[1]:02d}.json").write_text(
        json.dumps({"title": f"{ym[0] % 100}년 {ym[1]}월", "items": cur}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return diff


def main():
    files = [p for p in HERE.glob("*.xlsx") if not p.name.startswith("~$")]
    if not files:
        raise SystemExit(f"{HERE} 폴더에 요율표 엑셀(.xlsx)이 없습니다.")
    src = max(files, key=lambda p: p.stat().st_mtime)
    wb = openpyxl.load_workbook(src, read_only=True, data_only=True)
    main_rows, extras = read_main(wb.worksheets[0])
    data = {
        "source": source_label(src),
        "month": (re.search(r"\d{4}\.\d{2}", src.stem) or [src.stem])[0],
        "rows": main_rows,
        # 두 번째 시트(프로모션)는 싣지 않는다 - 앱의 'O월 변동' 탭은 2026-11에 없앰
        "special": [],
    }
    mfg, mfg_src = load_mfg()
    pack, pack_src = load_pack(src)
    use, use_src = load_use()
    seq, seq_src = load_seq()
    hit_mfg, hit_pack, hit_use, hit_eff = apply_lookups(mfg, pack, use, data, extras, seq)
    diff = compare_with_previous(data["rows"], source_ym(src))
    if diff:
        data["diff"] = diff
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    html = TEMPLATE.read_text(encoding="utf-8").replace("/*__DATA__*/null", payload)
    OUT.write_text(html, encoding="utf-8")
    # PWA(pwa/)용 데이터 - 같은 내용을 JSON으로. `python pwa/admin.py upload-data`로 Cloudflare에 올린다.
    PWA_DATA.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{src.name} → {OUT.name}: {len(data['rows'])}행, 특이사항 {len(data['special'])}구역, "
          f"{OUT.stat().st_size / 1e6:.1f}MB")
    print(f"제조형태({mfg_src}): {hit_mfg:,}/{len(data['rows']):,}행 매칭")
    print(f"포장정보({pack_src}): {hit_pack:,}/{len(data['rows']):,}행 매칭")
    if diff:
        print(f"지난달({diff['label']}) 비교: 신규 {len(diff['new'])}, 요율 상승 {len(diff['up'])}, 하락 {len(diff['down'])}, "
              f"약가 변동 {len(diff['price'])}, 빠진 품목 {len(diff['gone'])}")
    else:
        print("지난달 자료가 없어 월별 비교는 만들지 않았습니다(이번 달 자료를 저장해 다음 달부터 비교).")
    print(f"품목번호({seq_src}): {sum(1 for r in data['rows'] if r[13]):,}행, 같은 성분 묶음 {sum(1 for r in data['rows'] if r[14]):,}행")
    print(f"약효군 {len(data['groups'])}종, 생동 표시 {sum(1 for r in data['rows'] if r[12]):,}행")
    print(f"용법용량({use_src}): {hit_use:,}/{len(data['rows']):,}행, 효능효과 {hit_eff:,}행 매칭, 서로 다른 문구 {len(data['uses']):,}개")


if __name__ == "__main__":
    main()
