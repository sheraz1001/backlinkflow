// Tiny local "directories" for end-to-end tests of the engine.
import http from 'http';
const page = (b) => `<!doctype html><html><head><title>Fixture</title></head><body>${b}</body></html>`;
const FORM = `<h1>Submit your site</h1><form method="post" action="/thanks">
<label for="n">Site name</label><input id="n" name="site_name" required>
<label for="u">Website URL</label><input id="u" name="website" type="url" required>
<label for="e">Your email</label><input id="e" name="email" type="email" required>
<label for="d">Description</label><textarea id="d" name="desc" required></textarea>
<label for="c">Category</label><select id="c" name="cat"><option>Select…</option><option>Education</option><option>Travel</option><option>Software</option></select>
<input type="text" name="hp_trap" style="display:none">
<label><input type="checkbox" name="terms" required> I agree to the terms</label>
<label><input type="checkbox" name="news"> Send me the newsletter</label>
<button type="submit">Submit listing</button></form>`;
export let lastPost = null;
export function startFixtures(port = 4001) {
  return new Promise((res) => {
    const s = http.createServer((req, rsp) => {
      if (req.method === 'POST') { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { lastPost = Object.fromEntries(new URLSearchParams(b)); rsp.end(page('<h2>Thank you! Your submission has been received and is pending review.</h2>')); }); return; }
      const p = req.url.split('?')[0];
      if (p === '/submit') return rsp.end(page(FORM));
      if (p === '/home') return rsp.end(page('<nav><a href="/about">About</a> <a href="/submit">Submit your site</a></nav><p>A directory.</p>'));
      if (p === '/captcha') return rsp.end(page(FORM.replace('<button', '<div class="g-recaptcha" data-sitekey="x"></div><button')));
      if (p === '/login') return rsp.end(page('<form><input name="user"><input type="password" name="pw"><button>Log in</button></form>'));
      if (p === '/mysite') return rsp.end(`<html><head><title>Exam Prep Pro | Practice MCQs</title><meta name="description" content="Practice questions for medical licensing exams in the Gulf."></head><body><h1>Pass your exam</h1></body></html>`);
      if (p === '/listing') return rsp.end(page('<a href="https://examprep.test/">Exam Prep Pro</a>'));
      rsp.statusCode = 404; rsp.end('nope');
    });
    s.listen(port, () => res(s));
  });
}
