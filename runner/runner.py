#!/usr/bin/env python3
"""
Runs an exported scraper.py in a visible Chromium window.

It first asks whether the site needs a manual login. If so it opens the first page, waits until
you type "continue", then replays the recorded steps. Everything is saved in
downloads/<id>/ next to this file: data.json plus any files the site downloaded.

Usage: python runner.py [scraper.py] [--id NAME] [--downloads-dir DIR] [--profile DIR]
"""
import argparse, json, os, re, sys
from datetime import datetime, timezone
from pathlib import Path
from playwright.sync_api import sync_playwright, Locator, Error as PlaywrightError


def extract_steps(source):
    lines = source.splitlines()
    start = next((i for i, l in enumerate(lines) if "context.pages[0]" in l), None)
    end = next((i for i, l in enumerate(lines) if l.strip().startswith("final_url")), None)
    if start is None or end is None or end <= start:
        sys.exit("Could not find the recorded steps in the script. Was it exported by Visual Scraper?")
    body = [l for l in lines[start + 2:end] if l.strip()]  # skip the "try:" line
    base = min(len(l) - len(l.lstrip()) for l in body) if body else 0
    return [l[base:] for l in body]


def wait_for_continue(message):
    print(f"\n{message}")
    while input('Type "continue" when ready: ').strip().lower() not in ("continue", "c"):
        pass


def settle(page):
    try:
        page.wait_for_load_state("domcontentloaded", timeout=15000)
    except Exception:
        pass


def extract(locator, mode):
    if mode == "value":
        return locator.input_value(timeout=15000)
    if mode in ("href", "src", "alt"):
        return locator.get_attribute(mode, timeout=15000)
    if mode == "html":
        return locator.inner_html(timeout=15000)
    return locator.inner_text(timeout=15000).strip()


def compile_steps(step_lines):
    """Split the steps into top-level blocks (a statement plus its indented body)."""
    blocks = []
    for line in step_lines:
        if line.startswith((" ", "\t")) and blocks:
            blocks[-1].append(line)
        else:
            blocks.append([line])
    return ["\n".join(b) for b in blocks]


def ask_on_error(code, exc):
    print(f"\nStep failed:\n    {code.splitlines()[0][:150]}\n{type(exc).__name__}: {str(exc).splitlines()[0] if str(exc) else ''}")
    print("You can act in the browser now (solve a captcha, log in, accept a certificate warning, close a popup).")
    while True:
        choice = input("[r] retry this step  [s] skip it and continue  [q] stop and save what was scraped: ").strip().lower()
        if choice in ("r", "s", "q"):
            return choice


def find_login_blocks(blocks):
    """Indexes of the recorded login steps: from after the first goto up to the submit click/Enter."""
    first = next((i for i, b in enumerate(blocks) if b.startswith("page.goto(")), None)
    if first is None:
        return set()
    pw = next((i for i in range(first + 1, min(first + 15, len(blocks)))
               if ".fill(" in blocks[i] and ("SCRAPER_SECRET" in blocks[i] or "password" in blocks[i].lower())), None)
    if pw is None:
        return set()
    submit = next((i for i in range(pw + 1, len(blocks)) if ".click()" in blocks[i] or ".press(" in blocks[i]), None)
    return set(range(first + 1, submit + 1)) if submit is not None else set()


def run_steps(blocks, ns, skip, start=0, ask=False):
    for idx in range(start, len(blocks)):
        if idx in skip:
            continue
        code = blocks[idx]
        if not run_block(code, ns, ask):
            return False
    return True


def run_block(code, ns, ask):
    attempts = [code, code, code.replace(".click()", ".click(force=True)")]
    last = None
    for n, attempt in enumerate(attempts):
        try:
            if n:
                settle(ns["page"])
            exec(attempt, ns)
            return True
        except KeyboardInterrupt:
            last = RuntimeError("interrupted by user (Ctrl+C)")
            break
        except Exception as exc:
            last = exc
    first_line = code.splitlines()[0][:150]
    reason = str(last).splitlines()[0] if str(last) else type(last).__name__
    if ask:
        choice = ask_on_error(code, last)
        if choice == "r":
            return run_block(code, ns, ask)
        return choice != "q"
    print(f"Step failed, continuing: {first_line}\n    {reason}")
    ns["errors"].append({"step": first_line, "error": reason})
    return True


def pick_match(locator):
    """Among several matches, prefer the first visible and enabled one."""
    try:
        for i in range(min(locator.count(), 50)):
            cand = locator.nth(i)
            if cand.is_visible() and cand.is_enabled():
                return cand
    except Exception:
        pass
    return locator.first


def patch_locator_actions():
    """When a locator matches several elements, act on the first visible one instead of failing."""
    for name in ("click", "fill", "press", "select_option", "check", "uncheck", "hover",
                 "inner_text", "input_value", "get_attribute", "inner_html"):
        original = getattr(Locator, name)

        def wrapper(self, *args, __orig=original, **kwargs):
            try:
                return __orig(self, *args, **kwargs)
            except PlaywrightError as exc:
                if "strict mode violation" not in str(exc):
                    raise
                return __orig(pick_match(self), *args, **kwargs)
        setattr(Locator, name, wrapper)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("script", nargs="?", default="scraper.py")
    parser.add_argument("--ask-on-error", action="store_true",
                        help="stop and ask (retry/skip/quit) when a step fails instead of continuing automatically")
    parser.add_argument("--id", default=datetime.now().strftime("run_%Y%m%d_%H%M%S"),
                        help="name of the folder created under the downloads directory")
    parser.add_argument("--downloads-dir", default=str(Path(__file__).resolve().parent / "downloads"))
    parser.add_argument("--profile", default=None, help="optional folder to keep logins between runs")
    parser.add_argument("--ignore-https-errors", action="store_true",
                        help="continue past invalid/untrusted certificates (only for sites you trust)")
    args = parser.parse_args()

    script = Path(args.script)
    if not script.exists():
        sys.exit(f"Script not found: {script}. Put the exported scraper.py next to runner.py.")
    blocks = compile_steps(extract_steps(script.read_text(encoding="utf-8")))

    manual_login = input("Does this site require a manual login? [y/N]: ").strip().lower().startswith("y")

    out_dir = Path(args.downloads_dir).resolve() / args.id
    out_dir.mkdir(parents=True, exist_ok=True)
    data, errors, downloads = {}, [], []

    def grab(data, errors, name, locator, mode):
        try:
            data[name] = extract(locator, mode)
        except Exception as exc:
            data[name] = None
            errors.append({"field": name, "error": str(exc)})

    def on_download(download):
        target = out_dir / download.suggested_filename
        n = 1
        while target.exists():
            target = out_dir / f"{Path(download.suggested_filename).stem}_{n}{Path(download.suggested_filename).suffix}"
            n += 1
        try:
            download.save_as(str(target))
            downloads.append(target.name)
            print(f"Downloaded: {target}")
        except Exception as exc:
            errors.append({"download": download.suggested_filename, "error": str(exc)})

    def watch(pg):
        pg.on("download", on_download)

    final_url = ""
    with sync_playwright() as p:
        patch_locator_actions()
        if args.profile:
            profile = Path(args.profile).resolve()
            profile.mkdir(parents=True, exist_ok=True)
            context = p.chromium.launch_persistent_context(
                user_data_dir=str(profile), headless=False, slow_mo=300,
                no_viewport=True, args=["--start-maximized"], accept_downloads=True,
                ignore_https_errors=args.ignore_https_errors,
            )
        else:
            browser = p.chromium.launch(headless=False, slow_mo=300, args=["--start-maximized"])
            context = browser.new_context(no_viewport=True, accept_downloads=True,
                                          ignore_https_errors=args.ignore_https_errors)
        context.set_default_timeout(10000)
        context.on("page", watch)
        page = context.pages[0] if context.pages else context.new_page()
        watch(page)
        page.bring_to_front()
        print("Chromium window opened (Playwright).")
        ns = {"os": os, "page": page, "data": data, "errors": errors, "grab": grab}
        try:
            skip, start = set(), 0
            if manual_login:
                first = next((i for i, b in enumerate(blocks) if b.startswith("page.goto(")), None)
                if first is not None:
                    run_steps(blocks, ns, set(range(len(blocks))) - {first}, first, args.ask_on_error)
                    settle(ns["page"])
                    start = first + 1
                wait_for_continue("Log in (and solve any captcha) in the browser window.")
                skip = find_login_blocks(blocks)
                if skip:
                    print("Skipping the recorded login steps.")
            print("Replaying steps...")
            run_steps(blocks, ns, skip, start, args.ask_on_error)
            final_url = ns["page"].url
            input("\nFinished. Press Enter to close the browser...")
        finally:
            context.close()

    output = {
        "_metadata": {
            "source_url": final_url,
            "captured_at": datetime.now(timezone.utc).isoformat(),
            "field_count": len(data),
            "failed_field_count": len(errors),
        },
        "data": data,
        "downloads": downloads,
        "errors": errors,
    }
    out_path = out_dir / "data.json"
    out_path.write_text(json.dumps(output, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"Saved {len(data)} fields and {len(downloads)} download(s) to {out_dir}")
    if errors:
        print(f"{len(errors)} field(s) failed; inspect the errors array in the JSON.")


if __name__ == "__main__":
    main()
