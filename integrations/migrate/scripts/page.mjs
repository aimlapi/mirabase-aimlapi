/** Puts the page's files that are not compiled next to its script. Fonts and wordmark are the console's. */
import { copyFileSync } from "node:fs";

const page = new URL("../src/agents-app/page/", import.meta.url);
const console = new URL("../../../apps/developer-console/public/", import.meta.url);
const to = new URL("../dist/agents-app/page/", import.meta.url);
for (const [from, name] of [
  [page, "index.html"],
  [page, "page.css"],
  [console, "mirabase-wordmark.svg"],
  [console, "fonts/Geist-Variable.woff2"],
  [console, "fonts/GeistMono-Variable.woff2"],
  [console, "fonts/Geist-OFL.txt"],
]) {
  copyFileSync(new URL(name, from), new URL(name.replace("fonts/", "").replace("mirabase-", ""), to));
}
