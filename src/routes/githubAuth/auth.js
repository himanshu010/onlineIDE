const crypto = require("crypto");
const express = require("express");
const axios = require("axios");

const { authCookie, safeReturnPath } = require("../../utils/cookies");
const renderApp = require("../../utils/renderApp");

const router = express.Router();

const clientId = process.env.CLIENT_G_ID;
const clientSecret = process.env.CLIENT_G_SECRET;
// GITHUB_OAUTH_URL points local test runs at a stand-in; production leaves it unset.
const GITHUB = process.env.GITHUB_OAUTH_URL || "https://github.com";
const TEN_MINUTES = 10 * 60 * 1000;

const exchange = (code) =>
  axios.post(
    `${GITHUB}/login/oauth/access_token`,
    { client_id: clientId, client_secret: clientSecret, code },
    { headers: { accept: "application/json" }, timeout: 15000 }
  );

// Checked once at start, so the server log says whether GitHub accepts the app's credentials before
// anyone tries to sign in. GitHub checks the client id and secret before the code, so a made-up code
// is refused with bad_verification_code when they are right and incorrect_client_credentials when
// they are not.
const missing = ["CLIENT_G_ID", "CLIENT_G_SECRET"].filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`GitHub sign-in: ${missing.join(" and ")} not set; signing in with GitHub will fail.`);
} else {
  exchange("startup-check").then(
    ({ data }) =>
      data && data.error === "incorrect_client_credentials"
        ? console.error("GitHub sign-in: GitHub refused CLIENT_G_ID and CLIENT_G_SECRET as a pair.")
        : console.log(`GitHub sign-in: GitHub accepted the app's credentials (client id ${clientId}).`),
    (error) => console.error("GitHub sign-in: GitHub could not be reached:", error.message)
  );
}

// What the visitor is told for each GitHub error code; the code and GitHub's description go to the log.
const messages = {
  access_denied: { text: "GitHub sign-in was cancelled.", status: 400 },
  bad_verification_code: { text: "That GitHub sign-in had expired or was already used. Please try again.", status: 400 },
  unverified_user_email: { text: "GitHub needs your primary email address verified before you can sign in with it.", status: 400 },
  expired_state: { text: "GitHub sign-in expired. Please try again.", status: 400 },
};
const unavailable = { text: "Signing in with GitHub isn’t working on this site right now. Everything else works without it.", status: 503 };

function fail(req, res, code, detail, returnTo) {
  const { text, status } = messages[code] || unavailable;
  console.error(`GitHub sign-in failed: ${code}${detail ? ` (${detail})` : ""}`);
  return renderApp(req, res, "error", { error: text, githubRetry: returnTo || "/github" }, { status });
}

// The return path and the OAuth `state` live in short cookies of this visitor, not in module
// variables shared by everyone using the site at the same moment.
const startSignIn = (req, res) => {
  const returnTo = safeReturnPath(req.query.parent_url);
  if (missing.length) return fail(req, res, "not_configured", `${missing.join(" and ")} not set`, returnTo);
  const state = crypto.randomBytes(16).toString("hex");
  res.cookie("oauthState", state, authCookie(req, TEN_MINUTES));
  res.cookie("oauthReturn", returnTo, authCookie(req, TEN_MINUTES));
  res.redirect(`${GITHUB}/login/oauth/authorize?client_id=${encodeURIComponent(clientId)}&state=${state}`);
};

router.get("/", startSignIn);
router.post("/", startSignIn);

router.get("/oauth-callback", async (req, res) => {
  const returnTo = safeReturnPath(req.cookies.oauthReturn);
  const expectedState = req.cookies.oauthState;
  res.clearCookie("oauthState");
  res.clearCookie("oauthReturn");
  if (!expectedState || req.query.state !== expectedState) {
    return fail(req, res, "expired_state", expectedState ? "state did not match" : "no state cookie", returnTo);
  }
  // GitHub sends the visitor back with ?error= when they cancel or the app is misconfigured.
  if (req.query.error) return fail(req, res, String(req.query.error), req.query.error_description, returnTo);
  if (typeof req.query.code !== "string" || !req.query.code) return fail(req, res, "missing_code", "", returnTo);

  let data;
  try {
    ({ data } = await exchange(req.query.code));
  } catch (error) {
    return fail(req, res, "unreachable", error.message, returnTo);
  }
  // GitHub answers a refused exchange with 200 and { error, error_description }.
  if (!data || !data.access_token) {
    return fail(req, res, (data && data.error) || "no_token", data && data.error_description, returnTo);
  }
  res.cookie("authPop", "authPop");
  res.cookie("auth", data.access_token, authCookie(req));
  return res.redirect(returnTo);
});

module.exports = router;
