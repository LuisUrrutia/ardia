import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

const site = new URL("../../", import.meta.url);
const root = new URL("../../../../", import.meta.url);

test("public /demo/ serves the GPUI WASM demo without a redirect page shadowing it", () => {
  assert.equal(existsSync(new URL("src/pages/demo.astro", site)), false);
  const html = readFileSync(new URL("public/demo/index.html", site), "utf8");
  const wasmMatch = html.match(/module_or_path:\s*"\.\/(ardia_web_demo_bg\.[0-9a-f]{8}\.wasm)"/);
  assert.ok(wasmMatch, "index.html must reference a content-hashed ardia_web_demo_bg.<hex8>.wasm");
  assert.ok(existsSync(new URL("public/demo/ardia_web_demo.js", site)));
  assert.equal(existsSync(new URL(`public/demo/${wasmMatch[1]}`, site)), false);
});

test("nginx proxies the content-hashed GPUI demo WASM with redirect handling and large header buffers", () => {
  const html = readFileSync(new URL("public/demo/index.html", site), "utf8");
  const wasmName = html.match(/module_or_path:\s*"\.\/(ardia_web_demo_bg\.[0-9a-f]{8}\.wasm)"/)?.[1];
  assert.ok(wasmName);

  const nginx = readFileSync(new URL("infra/site/nginx.conf", root), "utf8");
  const locationMatch = nginx.match(/location ~ "\^\/demo\/\(\?<demo_wasm>([^"]+?)\)\$" \{(.*?)\n  \}/s);
  assert.ok(locationMatch, "demo wasm regex location in infra/site/nginx.conf");
  assert.match(wasmName, new RegExp(`^${locationMatch[1]}$`));
  assert.match(locationMatch[2], /proxy_buffer_size 16k;/);
  assert.match(locationMatch[2], /error_page 301 302 307 = @demo_wasm_redirect;/);

  const redirectMatch = nginx.match(/location @demo_wasm_redirect \{(.*?)\n  \}/s);
  assert.ok(redirectMatch, "@demo_wasm_redirect location in infra/site/nginx.conf");
  assert.match(redirectMatch[1], /set \$saved_redirect_location '\$upstream_http_location';/);
  assert.match(redirectMatch[1], /proxy_cache demo_wasm;/);
  assert.match(redirectMatch[1], /add_header Content-Type application\/wasm;/);

  const deploy = readFileSync(new URL("infra/site/deploy.sh", root), "utf8");
  assert.match(deploy, /--exclude 'demo\/\*\.wasm'/);
});
