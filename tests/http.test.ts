import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

test(
  "private HTTP workflow, failed ingestion rollback, citation gating and in-flight invalidation",
  { timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "folio-it-"));
    let hold = false,
      answerMode = "valid",
      began: () => void = () => {},
      release: () => void = () => {};
    const model = createServer(async (req, res) => {
      for await (const _ of req) {
        /* Drain prompt. */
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
                  answer: "Meals cost 500 rupees.",
                  source: 1,
                  quote:
                    answerMode === "valid"
                      ? "Meals cost 500 rupees."
                      : "Fabricated quote.",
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
      body?: string | object,
      cookie = "",
    ) =>
      fetch("http://127.0.0.1:" + port + "/api/" + url, {
        method,
        headers: {
          "X-Folio-Request": "1",
          Cookie: cookie,
          "Content-Type":
            typeof body === "string"
              ? "application/octet-stream"
              : "application/json",
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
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
    const a = await account("a@folio.test"),
      b = await account("b@folio.test");
    const added = await call(
      "documents?name=guide.txt",
      "POST",
      "Meals cost 500 rupees.",
      a,
    );
    assert.equal(added.status, 201);
    const { id } = await added.json();
    assert.deepEqual(
      (await (await call("workspace", "GET", undefined, b)).json()).documents,
      [],
    );
    assert.equal(
      (
        await call(
          "chat",
          "POST",
          { docId: id, question: "What do meals cost?" },
          b,
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await call(
          "documents/" + id + "?name=scan.pdf&version=1",
          "PUT",
          "bad PDF",
          a,
        )
      ).status,
      422,
    );
    const ask = () =>
      call("chat", "POST", { question: "What do meals cost?" }, a);
    assert.equal((await (await ask()).json()).mode, "answer");
    answerMode = "invalid";
    assert.equal((await (await ask()).json()).mode, "abstain");
    answerMode = "valid";
    hold = true;
    const waiting = new Promise<void>((r) => {
      began = r;
    });
    const pending = ask();
    await waiting;
    assert.equal(
      (
        await call(
          "documents/" + id + "?name=new.txt&version=1",
          "PUT",
          "Meals cost 700 rupees.",
          a,
        )
      ).status,
      200,
    );
    release();
    assert.equal((await pending).status, 409);
    hold = false;
    assert.equal(
      (await call("documents/" + id + "?version=1", "DELETE", undefined, a))
        .status,
      409,
    );
    assert.equal(
      (await call("documents/" + id + "?version=2", "DELETE", undefined, a))
        .status,
      204,
    );
    assert.equal((await (await ask()).json()).mode, "abstain");
    assert.equal((await call("auth/logout", "POST", {}, a)).status, 204);
    assert.equal((await call("workspace", "GET", undefined, a)).status, 401);
  },
);
