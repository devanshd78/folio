import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

test(
  "private HTTP workflow, failed ingestion rollback, citation gating and in-flight invalidation",
  { timeout: 90000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "folio-it-"));
    let lastPrompt = "",
      offline = false,
      hold = false,
      answerMode = "valid",
      began: () => void = () => {},
      release: () => void = () => {};
    const model = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      lastPrompt = Buffer.concat(chunks).toString("utf8");
      if (offline) {
        res.writeHead(503).end();
        return;
      }
      if (hold) {
        began();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              claims: [
                {
                  source: 1,
                  unit: answerMode === "valid" ? 1 : 999,
                },
              ],
            }),
          },
        }),
      );
    });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    const temp = createServer();
    temp.listen(0, "127.0.0.1");
    await once(temp, "listening");
    const port = (temp.address() as AddressInfo).port;
    await new Promise<void>((r) => temp.close(() => r()));
    const api = spawn(
      process.execPath,
      ["--experimental-strip-types", "server/main.ts"],
      {
        env: {
          ...process.env,
          DATA_DIR: dir,
          API_PORT: String(port),
          OLLAMA_URL:
            "http://127.0.0.1:" + (model.address() as AddressInfo).port,
        },
        stdio: "ignore",
      },
    );
    const closed = once(api, "exit");
    t.after(async () => {
      release();
      api.kill();
      await closed;
      model.closeAllConnections();
      model.close();
      await rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 150,
      });
    });
    const call = (
      url: string,
      method = "GET",
      body?: string | object | Uint8Array,
      cookie = "",
      workspace?: string,
    ) =>
      fetch("http://127.0.0.1:" + port + "/api/" + url, {
        method,
        headers: {
          "X-Folio-Request": "1",
          Cookie: cookie,
          ...(workspace && { "X-Folio-Workspace": encodeURIComponent(workspace) }),
          "Content-Type":
            typeof body === "string" || body instanceof Uint8Array
              ? "application/octet-stream"
              : "application/json",
        },
        body: body instanceof Uint8Array ? Uint8Array.from(body)
          : typeof body === "string" ? body : JSON.stringify(body),
      });
    for (let i = 0; i < 100; i++) {
      try {
        await call("workspace");
        break;
      } catch {
        await delay(60);
      }
    }
    assert.equal((await call("workspace")).status, 401);
    async function account(email: string) {
      const res = await call("auth/signup", "POST", {
        email,
        password: "testing-password",
      });
      assert.equal(res.status, 200);
      return res.headers.get("set-cookie")!.split(";")[0];
    }
    async function expectStatus(request: Promise<Response>, status: number) {
      const response = await request;
      assert.equal(response.status, status, await response.text());
    }
    async function readJson(request: Promise<Response>, status = 200) {
      const response = await request;
      assert.equal(response.status, status);
      return response.json();
    }
    function client(cookie: string) {
      return {
        workspace: () => readJson(call("workspace", "GET", undefined, cookie)),
        upload: (name: string, body: string | Uint8Array) =>
          call("documents?name=" + name, "POST", body, cookie),
        replace: (id: string, version: number, name: string, text: string) =>
          call(`documents/${id}?name=${name}&version=${version}`, "PUT", text, cookie),
        remove: (id: string, version: number) =>
          call(`documents/${id}?version=${version}`, "DELETE", undefined, cookie),
        page: (id: string, version: number, page = 1) =>
          call(`documents/${id}/pages/${page}?version=${version}`, "GET", undefined, cookie),
        ask: (question = "What do meals cost?", docId?: string) =>
          call("chat", "POST", { question, docId }, cookie),
      };
    }
    async function changeDuringGeneration(
      ask: () => Promise<Response>, change: () => Promise<void>,
    ) {
      hold = true;
      const started = new Promise<void>((resolve) => { began = resolve; });
      const pending = ask();
      try {
        await Promise.race([
          started,
          pending.then(() => { throw Error("Expected the model to start generating."); }),
        ]);
        await change();
      } finally {
        hold = false;
        release();
      }
      return pending;
    }

    const aliceSession = await account("a@folio.test");
    const bobSession = await account("b@folio.test");
    const alice = client(aliceSession);
    const bob = client(bobSession);
    // A second tab logged in as Bob while the first still displays Alice's workspace.
    await expectStatus(call("documents?name=stale.txt", "POST", "Private text.", bobSession, "a@folio.test"), 409);
    await expectStatus(call("auth/logout", "POST", {}, bobSession, "a@folio.test"), 409);
    const { id } = await readJson(alice.upload("guide.txt", "Meals cost 500 rupees."), 201);
    assert.deepEqual((await bob.workspace()).documents, []);
    await expectStatus(bob.ask("What do meals cost?", id), 404);
    await expectStatus(bob.page(id, 1), 404);
    await expectStatus(bob.remove(id, 1), 404);
    await expectStatus(bob.replace(id, 1, "guide.txt", "Another account."), 404);
    assert.deepEqual((await readJson(bob.ask())).claims, []);
    await expectStatus(bob.upload("guide.txt", "Meals cost 900 pesos."), 201);
    await expectStatus(alice.upload("GUIDE.txt", "Duplicate title."), 409);
    await expectStatus(alice.replace(id, 1, "scan.pdf", "bad PDF"), 422);
    assert.deepEqual((await readJson(alice.page(id, 1))).passages, ["Meals cost 500 rupees."]);

    const first = await readJson(alice.ask());
    assert.equal(first.mode, "answer");
    assert.equal(first.claims[0].source.docId, id);
    assert.equal(first.claims[0].source.version, 1);
    assert.equal(first.claims[0].quote, "Meals cost 500 rupees.");
    assert.doesNotMatch(lastPrompt, /900 pesos/);
    answerMode = "invalid";
    assert.equal((await readJson(alice.ask())).mode, "abstain");
    answerMode = "valid";
    const stale = await changeDuringGeneration(alice.ask, () =>
      expectStatus(alice.replace(id, 1, "new.txt", "Meals cost 700 rupees."), 200),
    );
    assert.equal(stale.status, 409);
    assert.doesNotMatch(await stale.text(), /500|rupees|guide\.txt/i);
    const replacement = await readJson(alice.ask());
    assert.equal(replacement.mode, "answer");
    assert.equal(replacement.claims[0].source.version, 2);
    assert.equal(replacement.claims[0].source.title, "new.txt");
    assert.equal(replacement.claims[0].quote, "Meals cost 700 rupees.");
    assert.doesNotMatch(lastPrompt, /500 rupees|900 pesos/);
    await expectStatus(alice.page(id, 1), 409);
    await expectStatus(alice.replace(id, 1, "stale.txt", "Old version."), 409);
    await expectStatus(alice.remove(id, 1), 409);
    const deleted = await changeDuringGeneration(alice.ask, () => expectStatus(alice.remove(id, 2), 204));
    assert.equal(deleted.status, 409);
    assert.equal((await readJson(alice.ask())).mode, "abstain");
    assert.deepEqual((await alice.workspace()).documents, []);
    await expectStatus(alice.page(id, 2), 404);
    assert.equal((await bob.workspace()).documents.length, 1);

    await t.test("whole-document résumé requests use the selected current source", async () => {
      const prompt = "Give me a summary of document";
      assert.equal((await readJson(alice.ask(prompt))).mode, "abstain");
      const file = await readFile("tests/fixtures/synthetic-resume.pdf");
      const cv = (await readJson(alice.upload("resume.pdf", file), 201)).id;
      for (const scope of [undefined, cv]) {
        const summary = await readJson(alice.ask(prompt, scope));
        assert.equal(summary.mode, "summary");
        assert.ok(summary.claims.length >= 2);
        const pages = new Set<number>();
        for (const claim of summary.claims) {
          assert.equal(claim.source.docId, cv);
          assert.equal(claim.source.version, 1);
          assert.ok(claim.source.body.includes(claim.quote));
          pages.add(claim.source.page);
        }
        assert.deepEqual([...pages].sort(), [1, 2]);
        assert.match(JSON.stringify(summary.claims), /Northhaven|Casey|transit/);
        assert.doesNotMatch(JSON.stringify(summary.claims), /pesos/);
      }
      await expectStatus(bob.ask(prompt, cv), 404);
      const unrelated = (await readJson(alice.upload("other.txt", "Saffron inventory is checked weekly."), 201)).id;
      const ambiguous = await readJson(alice.ask(prompt), 400);
      assert.match(ambiguous.error, /select one document/i);
      const library = await readJson(alice.ask("Summarize my documents."));
      assert.equal(library.mode, "summary");
      assert.equal(new Set(library.claims.map((c: { source: { docId: string } }) => c.source.docId)).size, 2);
      const selected = await readJson(alice.ask("Summarize this document.", cv));
      assert.equal(selected.mode, "summary");
      assert.doesNotMatch(JSON.stringify(selected.claims), /Saffron|pesos/);

      const currentCV = "Jordan Wren coordinates marine surveys.\n\nJordan leads seasonal shoreline mapping.";
      await expectStatus(alice.replace(cv, 1, "current-resume.txt", currentCV), 200);
      const revised = await readJson(alice.ask(prompt, cv));
      assert.equal(revised.mode, "summary");
      assert.ok(revised.claims.length > 0);
      for (const claim of revised.claims) {
        assert.equal(claim.source.version, 2);
        assert.equal(claim.source.docId, cv);
        assert.ok(currentCV.includes(claim.quote));
      }
      await expectStatus(alice.remove(cv, 2), 204);
      await expectStatus(alice.ask(prompt, cv), 404);
      await expectStatus(alice.remove(unrelated, 1), 204);
      assert.deepEqual((await readJson(alice.ask(prompt))).claims, []);
    });

    // Check a PDF table with the binary upload, preview and chat routes used by the UI.
    offline = true;
    const pdf = await readFile("examples/Fieldwork-handbook-v1.pdf");
    const handbook = (await readJson(alice.upload("handbook.pdf", pdf), 201)).id;
    const preview = await readJson(alice.page(handbook, 1, 2));
    assert.equal(preview.page, 2);
    assert.equal(preview.pages, 2);
    assert.equal(preview.version, 1);
    assert.match(preview.passages.join("\n"), /Delhi\s+INR 4,500/);
    await expectStatus(alice.page(handbook, 1, 3), 404);
    await expectStatus(alice.page(handbook, Number.NaN, 1), 400);
    const table = await readJson(alice.ask("What is the nightly hotel limit for Delhi?", handbook));
    assert.equal(table.mode, "excerpt");
    assert.equal(table.claims[0].source.page, 2);
    assert.equal(table.claims[0].source.docId, handbook);
    assert.match(table.claims[0].quote, /Delhi\s+INR 4,500/);
    const listedTable = await readJson(alice.ask("What is the listed hotel limit per night for Delhi?", handbook));
    assert.equal(listedTable.mode, "excerpt");
    assert.match(listedTable.claims[0].quote, /Delhi\s+INR 4,500/);
    const unsupported = await readJson(alice.ask("Who is the astronaut on Mars?", handbook));
    assert.equal(unsupported.mode, "abstain");
    assert.deepEqual(unsupported.claims, []);

    offline = false;
    const signedOut = await changeDuringGeneration(
      () => alice.ask("What is the receipt deadline?"),
      () => expectStatus(call("auth/logout", "POST", {}, aliceSession), 204),
    );
    assert.equal(signedOut.status, 401);
    await expectStatus(call("workspace", "GET", undefined, aliceSession), 401);
    const login = (password: string) =>
      call("auth/login", "POST", { email: "a@folio.test", password });
    await expectStatus(login("wrong-password"), 401);
    const signedIn = await login("testing-password");
    assert.equal(signedIn.status, 200);
    const current = signedIn.headers.get("set-cookie")!.split(";")[0];
    assert.notEqual(current, aliceSession);
    assert.equal((await client(current).workspace()).documents[0].id, handbook);

    // Sign out after the server has accepted the upload headers, before
    // sending the file. Completing that upload must not create a document.
    const slow = request(`http://127.0.0.1:${port}/api/documents?name=late.txt`, {
      method: "POST",
      headers: {
        "X-Folio-Request": "1",
        "Content-Type": "application/octet-stream",
        Expect: "100-continue",
        Cookie: current,
      },
    });
    const accepted = once(slow, "continue");
    const completed = once(slow, "response");
    slow.flushHeaders();
    await accepted;
    await expectStatus(call("auth/logout", "POST", {}, current), 204);
    slow.end("This upload was revoked.");
    const [response] = await completed;
    assert.equal(response.statusCode, 401);
    response.resume();
    const reauthenticated = await login("testing-password");
    const restored = client(reauthenticated.headers.get("set-cookie")!.split(";")[0]);
    assert.deepEqual((await restored.workspace()).documents.map((doc: { id: string }) => doc.id), [handbook]);
  },
);
