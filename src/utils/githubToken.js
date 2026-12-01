// The visitor's GitHub token from the `auth` cookie. The site's earlier sign-in stored whatever
// GitHub sent back, so a failed sign-in could leave `auth=undefined`, which reads as signed in and
// makes every GitHub request fail with "Bad credentials". Anything that is not token-shaped is
// cleared here.
const tokenShape = /^[A-Za-z0-9_]{20,255}$/;

function githubToken(req, res) {
  const value = req.cookies && req.cookies.auth;
  if (value === undefined) return undefined;
  if (typeof value === "string" && tokenShape.test(value)) return value;
  res.clearCookie("auth");
  return undefined;
}

module.exports = githubToken;
