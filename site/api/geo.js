// Vercel function: the visitor's country (from Vercel's edge header) and whether Blind Stock is blocked there.
// Stock tokens are not available in the US, the UK, Canada or Switzerland: buying and opening gift links are blocked.
const BLOCKED = ["US", "GB", "CA", "CH"];

export default function handler(req, res) {
  const country = (req.headers["x-vercel-ip-country"] || "").toUpperCase() || null;
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({ country, blocked: country ? BLOCKED.includes(country) : false });
}
