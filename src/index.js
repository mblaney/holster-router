import {randomBytes} from "crypto"
import {createRouter} from "./router.js"
import {createAdmin, writeUserLimit} from "./admin.js"
import {createMail} from "./mail.js"

// Defense in depth for errors outside any request entirely (background
// timers, startup code) - e.g. mapLoginCodes()'s own .on() listener
// below, or a consuming app's periodic tasks. Registered once here since
// routerAdmin() is the one entry point every consumer already calls.
process.on("unhandledRejection", err => {
  console.error("Unhandled rejection:", err)
})
process.on("uncaughtException", err => {
  console.error("Uncaught exception:", err)
})

export default function routerAdmin(holster, opts = {}) {
  const username = opts.username ?? "host"
  const password = opts.password ?? "password"
  // The host's password protects every account's shared data, since the
  // host's encrypted keys are public and can be guessed at offline.
  if (password === "password") {
    console.warn(
      "Warning: the host account is using the default password, please set a long random password",
    )
  }
  const appHost = opts.appHost ?? "http://localhost:3000"
  const hostStorageLimit = opts.hostStorageLimit ?? 1024
  const accountDefaults = {...opts.accountDefaults, host: appHost}
  const mail = createMail({...opts, appHost})

  const user = holster.user()
  // loginCodes is a map of login codes and their (random) holster keys,
  // stored in memory to avoid decrypting them in each of the functions they're
  // required in.
  const loginCodes = new Map()

  function mapLoginCodes() {
    if (!user.is) {
      console.log("mapLoginCodes: Host error")
      return
    }

    user
      .get("available")
      .next("login_codes")
      .on(async codes => {
        if (!codes) return

        for (const [key, enc] of Object.entries(codes)) {
          const login = await holster.SEA.decrypt(enc, user.is)
          if (login && !loginCodes.has(login.code)) {
            login.key = key
            loginCodes.set(login.code, login)
          }
        }
      }, true)
  }

  // Gives each account a random data key, shared with it the same way as
  // login codes, for apps to encrypt the account's own data with. The host
  // can read it too, and re-shares it when a password reset changes the
  // account's keys.
  async function shareDataKeys() {
    // Read once so existing keys aren't checked one account at a time.
    const existing = await user.get("shared").next("data_key")
    const codes = new Set(Object.keys(existing ?? {}))

    user.get("accounts").on(async accounts => {
      if (!accounts) return

      for (const [code, account] of Object.entries(accounts)) {
        if (!account?.epub || codes.has(code)) continue

        codes.add(code)
        const secret = await holster.SEA.secret(account, user.is)
        const key = randomBytes(32).toString("base64")
        const enc = await holster.SEA.encrypt(key, secret)
        try {
          await user.get("shared").next("data_key").next(code).put(enc)
        } catch (err) {
          console.log(err)
          codes.delete(code)
        }
      }
    }, true)
  }

  console.log("Trying auth credentials for " + username)
  user.auth(username, password, async err => {
    if (err) {
      console.log(err)
    } else {
      console.log(username + " logged in")
      mapLoginCodes()
      if (opts.dataKeys) shareDataKeys().catch(console.log)
      await writeUserLimit(user.is.pub, hostStorageLimit)
      opts.authenticated?.()
    }
  })

  return {
    router: createRouter(holster, loginCodes, mail, accountDefaults, opts),
    admin: createAdmin(holster, loginCodes, mail, opts),
    utils: {mail: mail.send, writeUserLimit},
  }
}
