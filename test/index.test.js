import {describe, test} from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import {createTestUser} from "./setup.js"
import routerAdmin from "../src/index.js"

const dirs = []

describe("routerAdmin authenticated option", () => {
  test("is called once the host account logs in successfully", async () => {
    const {holster, dir} = await createTestUser()
    dirs.push(dir)

    // createTestUser already logs the same holster.user() singleton in as
    // testuser/testpassword - routerAdmin() re-authenticating with the
    // same real credentials is a second, idempotent login, which is what
    // "authenticated" should fire from here.
    await new Promise(resolve => {
      routerAdmin(holster, {
        username: "testuser",
        password: "testpassword",
        authenticated: resolve,
      })
    })
  })

  test("is not called when the credentials are wrong", async () => {
    const {holster, dir} = await createTestUser()
    dirs.push(dir)

    let called = false
    routerAdmin(holster, {
      username: "testuser",
      password: "wrongpassword",
      authenticated: () => {
        called = true
      },
    })

    // No event to await for a failed login, so give the (mocked, local)
    // auth attempt a moment to resolve before checking.
    await new Promise(resolve => setTimeout(resolve, 500))
    assert.equal(called, false)
  })

  test("is optional - routerAdmin works without it", async () => {
    const {holster, dir} = await createTestUser()
    dirs.push(dir)

    const {router, admin} = routerAdmin(holster, {
      username: "testuser",
      password: "testpassword",
    })
    assert.ok(router)
    assert.ok(admin)
  })
})

describe("routerAdmin dataKeys option", () => {
  // Resolves once the host has stored a data key for code.
  async function waitForDataKey(user, code) {
    for (let i = 0; i < 50; i++) {
      const enc = await user.get("shared").next("data_key").next(code)
      if (enc) return enc
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    return null
  }

  test("shares a data key with each account that the account can decrypt", async () => {
    const {holster, user, dir} = await createTestUser()
    dirs.push(dir)

    const pair = await holster.SEA.pair()
    await user
      .get("accounts")
      .next("alice-code")
      .put({pub: pair.pub, epub: pair.epub})

    await new Promise(resolve => {
      routerAdmin(holster, {
        username: "testuser",
        password: "testpassword",
        dataKeys: true,
        authenticated: resolve,
      })
    })

    const enc = await waitForDataKey(user, "alice-code")
    const secret = await holster.SEA.secret(user.is, pair)
    const key = await holster.SEA.decrypt(enc, secret)
    assert.equal(typeof key, "string")
    assert.equal(Buffer.from(key, "base64").length, 32)
  })

  test("keeps an account's existing data key", async () => {
    const {holster, user, dir} = await createTestUser()
    dirs.push(dir)

    const pair = await holster.SEA.pair()
    await user
      .get("accounts")
      .next("bob-code")
      .put({pub: pair.pub, epub: pair.epub})
    const secret = await holster.SEA.secret(pair, user.is)
    const existing = await holster.SEA.encrypt("existing-key", secret)
    await user.get("shared").next("data_key").next("bob-code").put(existing)

    await new Promise(resolve => {
      routerAdmin(holster, {
        username: "testuser",
        password: "testpassword",
        dataKeys: true,
        authenticated: resolve,
      })
    })
    await new Promise(resolve => setTimeout(resolve, 500))

    const enc = await user.get("shared").next("data_key").next("bob-code")
    assert.equal(await holster.SEA.decrypt(enc, secret), "existing-key")
  })
})

test("cleanup", (t, done) => {
  const remaining = [...dirs]
  const next = err => {
    if (err || !remaining.length) return done(err)
    fs.rm(remaining.shift(), {recursive: true, force: true}, next)
  }
  // Holster relays writes over the mocked websocket asynchronously, so a
  // put's callback can fire before the data is durably on disk. Give
  // in-flight writes from the last test a moment to settle before removing
  // its directory.
  setTimeout(next, 500)
})
