# Running an exported scraper

1. Install Python 3.10 or newer.
2. Create and activate a virtual environment (recommended).
3. Install dependencies:

   ```bash
   python -m pip install -r requirements.txt
   python -m playwright install chromium
   ```

4. Put the exported `scraper.py` in this folder (next to `runner.py`).
5. Run:

   ```bash
   python runner.py
   ```

`runner.py` replays the recorded steps from `scraper.py` in a visible Chromium window.

1. It first asks **"Does this site require a manual login? [y/N]"**.
2. If you answer `y`, it opens the first page and waits. Log in (and solve any captcha) in the
   browser, then type `continue` in the terminal. The recorded login steps are skipped and the
   rest of the script runs without further prompts.
3. Everything is saved in `downloads/<id>/` (next to `runner.py`): `data.json` with the scraped
   values, plus any files the site downloaded during the run.

If a step fails (certificate error, captcha, timeout, missing element) the runner does not exit.
It pauses and asks: **r** retry, **s** skip the step, or **q** stop and save what was scraped.
While it waits you can act in the browser, then retry. Ctrl+C during a step opens the same menu.

For a site with an invalid certificate that you trust, add `--ignore-https-errors`.

The browser starts fresh each run and no profile folder is created. To keep logins between runs,
pass `--profile ./scraper_browser_profile`.

Options:

```bash
python runner.py path/to/scraper.py
python runner.py --id my_run                  # folder name under downloads/
python runner.py --downloads-dir D:\scrapes
python runner.py --profile "./another-profile"
```

Do not copy your normal Chrome profile, export cookies, or put passwords/OTP values in the
script. For recorded password fields, set `SCRAPER_SECRET_<n>` environment variables.
