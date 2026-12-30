#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AMS 确定性机械检查（Python 正本，不靠模型、不联网）。

命令：
  python wiki_checks.py wiki_lint <记忆目录> [--json]
  python wiki_checks.py sweep_stubs <记忆目录> [--scope <库名/子目录>] [--json]
  python wiki_checks.py lint_notes <记忆目录> [--json]

原设计 L68 / v0.4 §3.3：收尾必须由确定性 Python 跑 sweep_stubs 清存根、wiki_lint 查死链/结构。
Node 侧（core/lib/wiki.mjs、bin/ams.mjs、Dreaming 引擎）只是本文件的薄包装，检查规则只在这里维护。
退出码：0 通过；1 检查未通过或出错（--json 时 stdout 仍给结构化结果/错误）。
"""
import json
import os
import re
import sys

NON_PAGES = {"_index.md", "检索手册.md", "schema.md"}
WIKI_PAGE_MAX_BYTES = 100 * 1024
NOTE_STUB_RE = re.compile(r"^MOVED TO Memory notes/([^\r\n]+\.md)$")
SOURCE_LINE_RE = re.compile(r"^\s*(?:[-*]\s*)?来源会话\s*[：:]\s*(.+?)\s*$", re.M)


def wiki_root(memoria_dir):
    return os.path.join(memoria_dir, "Memory wiki")


def notes_root(memoria_dir):
    return os.path.join(memoria_dir, "Memory notes")


def _rel(root, full):
    return os.path.relpath(full, root).replace("\\", "/")


def _walk_md(root, out, errors, root_label):
    """按名字排序递归列出 .md；忽略点文件/node_modules；不可读目录记错误。"""
    try:
        entries = sorted(os.scandir(root), key=lambda e: e.name)
    except OSError as error:
        errors.append("%s目录不可读：%s（%s）" % (root_label, _rel(os.path.dirname(root), root) or ".", error))
        return
    for entry in entries:
        if entry.name.startswith(".") or entry.name == "node_modules":
            continue
        if entry.is_dir(follow_symlinks=False):
            _walk_md(entry.path, out, errors, root_label)
            continue
        if not entry.name.endswith(".md"):
            continue
        out.append((entry.name, entry.path))


def parse_frontmatter(text):
    m = re.match(r"^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)", text)
    if not m:
        return {"data": None, "body": text, "duplicates": [], "blocks": 0}
    data = {}
    duplicates = []
    for line in re.split(r"\r?\n", m.group(1)):
        kv = re.match(r"^([A-Za-z0-9_-]+)\s*:\s*(.*)$", line.strip())
        if not kv:
            continue
        key = kv.group(1)
        if key in data:
            duplicates.append(key)
        value = kv.group(2).strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        data[key] = value
    rest = text[m.end():]
    extra = 1 if re.match(r"^\s*---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)", rest) else 0
    return {"data": data, "body": rest, "duplicates": duplicates, "blocks": 1 + extra}


def is_stub_text(text):
    return re.match(r"^MOVED TO \[\[[^\]\r\n]+\]\]$", text.strip()) is not None


def link_targets(text):
    return [m.group(1).strip() for m in re.finditer(r"\[\[([^\[\]|#\r\n]+)(?:[|#][^\[\]\r\n]*)?\]\]", text)]


def read_text(path):
    with open(path, "r", encoding="utf-8", newline="") as f:
        return f.read()


def lint_wiki_lib(memoria_dir):
    root = wiki_root(memoria_dir)
    pages = []
    extra_indexes = []
    errors = []
    all_markdown = []
    if os.path.exists(root):
        found = []
        _walk_md(root, found, errors, "")
        for name, full in found:
            rel = _rel(root, full)
            try:
                content = read_text(full)
            except (OSError, UnicodeDecodeError):
                errors.append("页面不可读：%s" % rel)
                continue
            all_markdown.append({"rel": rel, "content": content})
            if name == "_index.md" and os.path.abspath(full) != os.path.abspath(os.path.join(root, "_index.md")):
                extra_indexes.append(rel)
            if name in NON_PAGES:
                continue
            pages.append({"file": full, "rel": rel, "slug": name[:-3], "content": content, "stub": is_stub_text(content)})

    problems = list(errors)
    for rel in extra_indexes:
        problems.append("禁止子目录 _index.md：%s" % rel)
    page_rels = {p["rel"] for p in pages}
    for item in all_markdown:
        if len(item["content"].encode("utf-8")) > WIKI_PAGE_MAX_BYTES and item["rel"] not in page_rels:
            problems.append("文件超过 100KB：%s" % item["rel"])

    active = {}
    stubs = {}
    for page in pages:
        if page["stub"]:
            m = re.search(r"MOVED TO \[\[([^\]\r\n]+)\]\]", page["content"].strip())
            target = m.group(1).strip() if m else ""
            stubs[page["slug"]] = target
            continue
        if not re.match(r"^[a-z0-9]+(?:-[a-z0-9]+)*$", page["slug"]):
            problems.append("slug 不合法（须小写字母/数字连字符）：%s" % page["rel"])
        if page["slug"] in active:
            problems.append("重复 slug：[[%s]]（%s 与 %s）" % (page["slug"], active[page["slug"]]["rel"], page["rel"]))
            continue
        if len(page["content"].encode("utf-8")) > WIKI_PAGE_MAX_BYTES:
            problems.append("文件超过 100KB：%s" % page["rel"])
        active[page["slug"]] = page

    for slug, target in stubs.items():
        if target not in active:
            problems.append("退役存根指向不存在或仍是存根的页：%s → [[%s]]" % (slug, target))
        if slug in active:
            problems.append("slug 冲突：%s 同时是活页与存根" % slug)

    index_file = os.path.join(root, "_index.md")
    index_text = None
    if os.path.exists(index_file):
        try:
            index_text = read_text(index_file)
        except (OSError, UnicodeDecodeError):
            index_text = None
    else:
        problems.append("缺少根 `Memory wiki/_index.md`")
    if index_text is None and os.path.exists(index_file):
        problems.append("缺少根 `Memory wiki/_index.md`")

    entry_order = []
    entry_set = set()
    if index_text is not None:
        occurrence = {}
        for line in re.split(r"\r?\n", index_text):
            targets = link_targets(line)
            if len(targets) > 1:
                problems.append("_index.md 每个条目应独占一行：%s" % line.strip()[:120])
            for target in targets:
                occurrence[target] = occurrence.get(target, 0) + 1
                if target not in entry_set:
                    entry_set.add(target)
                    entry_order.append(target)
        for target, count in occurrence.items():
            if count > 1:
                problems.append("_index.md 出现重复条目：[[%s]]" % target)
        if len(active) > 0 and not re.search(r"^##\s+\S", index_text, re.M):
            problems.append("_index.md 缺少按领域分组（## <领域>）")
        for slug in entry_order:
            if slug not in active:
                problems.append("_index.md 条目指向不存在或已退役的页：[[%s]]" % slug)
        for slug in active:
            if slug not in entry_set:
                problems.append("活跃页没有 _index.md 条目：[[%s]]" % slug)

    for slug, page in active.items():
        fm = parse_frontmatter(page["content"])
        data = fm["data"]
        if data is None:
            problems.append("缺少 frontmatter：%s" % page["rel"])
        else:
            if fm["blocks"] > 1:
                problems.append("重复 frontmatter 块：%s" % page["rel"])
            for key in fm["duplicates"]:
                problems.append("frontmatter 字段重复（%s）：%s" % (key, page["rel"]))
            if not data.get("name"):
                problems.append("frontmatter 缺 name：%s" % page["rel"])
            elif data.get("name") != slug:
                problems.append("frontmatter name（%s）与文件名 slug（%s）不一致：%s" % (data.get("name"), slug, page["rel"]))
            if not data.get("description"):
                problems.append("frontmatter 缺 description：%s" % page["rel"])
        for target in link_targets(fm["body"]):
            if target == slug:
                continue
            if target not in active and target not in stubs:
                problems.append("死链：[[%s]]（%s）" % (target, page["rel"]))

    return {
        "ok": len(problems) == 0,
        "entries": len(entry_set),
        "entryOrder": entry_order,
        "problems": problems,
        "activeSlugs": sorted(active.keys()),
        "stubSlugs": sorted(stubs.keys()),
        "root": root,
    }


def sweep_stubs_lib(memoria_dir, scope=""):
    root = wiki_root(memoria_dir)
    root_abs = os.path.abspath(root)
    scope_rel = ""
    if scope:
        if os.path.isabs(scope):
            target_abs = os.path.abspath(scope)
        else:
            target_abs = os.path.abspath(os.path.join(root, scope))
        if target_abs != root_abs and not target_abs.startswith(root_abs + os.sep):
            raise ValueError("sweepStubs scope 越界：%s" % scope)
        scope_rel = _rel(root, target_abs)
        if scope_rel == ".":
            scope_rel = ""
    found = []
    errors = []
    _walk_md(root, found, errors, "")
    removed = []
    failed = []
    for name, full in found:
        if name in NON_PAGES:
            continue
        rel = _rel(root, full)
        if scope_rel and not (rel == scope_rel or rel.startswith(scope_rel + "/")):
            continue
        try:
            content = read_text(full)
        except (OSError, UnicodeDecodeError):
            continue
        if not is_stub_text(content):
            continue
        try:
            if not is_stub_text(read_text(full)):
                continue
            os.unlink(full)
            removed.append(rel)
        except OSError as error:
            failed.append("%s（%s）" % (rel, error))
    if failed:
        done = "；已清掉：%s" % "、".join(removed) if removed else ""
        raise RuntimeError("清除存根失败：%s%s" % ("、".join(failed), done))
    return removed


def lint_notes_lib(memoria_dir):
    root = notes_root(memoria_dir)
    problems = []
    warnings = []
    files = []
    stubs = []
    note_sources = {}
    notes_file = os.path.join(root, "NOTES.md")
    outer = ""
    try:
        outer = read_text(notes_file)
    except (OSError, UnicodeDecodeError):
        problems.append("Memory notes/NOTES.md 缺失或不可读")
    if outer != "" and not outer.strip():
        problems.append("Memory notes/NOTES.md 为空")
    if os.path.exists(root):
        found = []
        walk_errors = []
        # 自定义遍历以保留与旧实现一致的中文错误文案
        def walk(dir_path):
            try:
                entries = sorted(os.scandir(dir_path), key=lambda e: e.name)
            except OSError as error:
                rel_dir = _rel(root, dir_path) or "."
                problems.append("Memory notes 目录不可读：%s（%s）" % (rel_dir, error))
                return
            for entry in entries:
                if entry.name.startswith(".") or entry.name == "node_modules":
                    continue
                if entry.is_dir(follow_symlinks=False):
                    walk(entry.path)
                    continue
                if not entry.name.endswith(".md"):
                    continue
                full = entry.path
                rel = _rel(root, full)
                if entry.name == "_index.md":
                    problems.append("Memory notes 禁止子索引：%s" % rel)
                try:
                    content = read_text(full)
                except (OSError, UnicodeDecodeError) as error:
                    problems.append("笔记不可读：%s（%s）" % (rel, error))
                    continue
                files.append({"rel": rel, "file": full, "content": content})
                if rel != "NOTES.md" and content.strip().startswith("MOVED TO"):
                    m = NOTE_STUB_RE.match(content.strip())
                    if not m:
                        problems.append("退役笔记存根必须只有一行 MOVED TO Memory notes/<相对路径>：%s" % rel)
                        continue
                    target = m.group(1).strip()
                    if ".." in target or target.startswith("/") or "\\" in target or not target.endswith(".md"):
                        problems.append("退役笔记存根目标不合法：%s → %s" % (rel, target))
                        continue
                    stubs.append({"rel": rel, "target": target})
        walk(root)
    rel_map = {f["rel"]: f for f in files}
    stub_set = {s["rel"] for s in stubs}
    for stub in stubs:
        if stub["target"] not in rel_map:
            problems.append("退役笔记存根指向不存在或仍是存根的笔记：%s → %s" % (stub["rel"], stub["target"]))
        elif stub["target"] in stub_set or rel_map[stub["target"]]["content"].strip().startswith("MOVED TO"):
            problems.append("退役笔记存根指向另一个存根：%s → %s" % (stub["rel"], stub["target"]))
    missing_source = []
    for f in files:
        rel = f["rel"]
        if rel == "NOTES.md" or rel in stub_set:
            continue
        if re.match(r"^MOVED TO", f["content"].strip()):
            continue
        ids = []
        for m in SOURCE_LINE_RE.finditer(f["content"]):
            for token in re.split(r"[、,，;；\s]+", m.group(1).strip()):
                token = token.strip()
                if token and token not in ids:
                    ids.append(token)
        if ids:
            note_sources[rel] = ids
        else:
            missing_source.append(rel)
    for rel in missing_source:
        warnings.append("笔记缺少来源会话标注（来源会话：<会话号>）：%s" % rel)
    return {
        "ok": len(problems) == 0,
        "files": [f["rel"] for f in files],
        "stubs": stubs,
        "problems": problems,
        "warnings": warnings,
        "missingSource": missing_source,
        "noteSources": note_sources,
    }


def _print_human(command, result):
    if command == "wiki_lint":
        print("_index.md 条目数：%s" % result["entries"])
        print("活跃页：%s；存根：%s" % (len(result["activeSlugs"]), len(result["stubSlugs"])))
        if result["ok"]:
            print("✓ Memory wiki 机械检查通过")
        else:
            print("✗ Memory wiki 机械检查未通过（%d 项）：" % len(result["problems"]), file=sys.stderr)
            for p in result["problems"]:
                print("  - %s" % p, file=sys.stderr)
    elif command == "sweep_stubs":
        removed = result["removed"]
        if not removed:
            print("没有需要清理的退役存根。")
        else:
            print("已清掉 %d 个存根：\n%s" % (len(removed), "\n".join("  - %s" % r for r in removed)))
    elif command == "lint_notes":
        print("笔记文件：%s；退役存根：%s" % (len(result["files"]), len(result["stubs"])))
        for w in result.get("warnings", []):
            print("  · %s" % w)
        if result["ok"]:
            print("✓ Memory notes 机械检查通过")
        else:
            print("✗ Memory notes 机械检查未通过（%d 项）：" % len(result["problems"]), file=sys.stderr)
            for p in result["problems"]:
                print("  - %s" % p, file=sys.stderr)


def main(argv):
    if len(argv) < 3:
        print("用法：wiki_checks.py wiki_lint|sweep_stubs|lint_notes <记忆目录> [--scope 目录] [--json]", file=sys.stderr)
        return 2
    command = argv[1]
    memoria_dir = argv[2]
    as_json = "--json" in argv[3:]
    scope = ""
    if "--scope" in argv:
        at = argv.index("--scope")
        if at + 1 >= len(argv):
            error = "--scope 后面要跟 Memory wiki 下的库名或子目录"
            if as_json:
                print(json.dumps({"ok": False, "error": error}, ensure_ascii=False))
            else:
                print(error, file=sys.stderr)
            return 2
        scope = argv[at + 1]
    try:
        if command == "wiki_lint":
            result = lint_wiki_lib(memoria_dir)
            if as_json:
                print(json.dumps(result, ensure_ascii=False))
            else:
                _print_human(command, result)
            return 0 if result["ok"] else 1
        if command == "sweep_stubs":
            removed = sweep_stubs_lib(memoria_dir, scope)
            result = {"ok": True, "removed": removed}
            if as_json:
                print(json.dumps(result, ensure_ascii=False))
            else:
                _print_human(command, result)
            return 0
        if command == "lint_notes":
            result = lint_notes_lib(memoria_dir)
            if as_json:
                print(json.dumps(result, ensure_ascii=False))
            else:
                _print_human(command, result)
            return 0 if result["ok"] else 1
        error = "未知检查命令：%s" % command
        if as_json:
            print(json.dumps({"ok": False, "error": error}, ensure_ascii=False))
        else:
            print(error, file=sys.stderr)
        return 2
    except Exception as error:  # noqa: BLE001 - 命令行要把错误原样报告给调用方
        message = str(error)
        if as_json:
            print(json.dumps({"ok": False, "error": message}, ensure_ascii=False))
        else:
            print("AMS 检查出错：%s" % message, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
