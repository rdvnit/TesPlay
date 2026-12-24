import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { httpError } from "./security.js";

export const AGES = [0, 6, 9, 12, 14, 16, 18];
export const AVATARS = ["cat", "dog", "bird", "fish", "rabbit", "turtle", "rocket", "star", "heart", "music", "ghost", "crown"];

export const defaultParental = () => ({ kids: false, maxAge: null, hideAdult: false, locked: false, avatar: null });

export function validateParental(value, current = defaultParental()) {
  const next = { ...defaultParental(), ...current };
  if (value.kids !== undefined) next.kids = !!value.kids;
  if (value.hideAdult !== undefined) next.hideAdult = !!value.hideAdult;
  if (value.locked !== undefined) next.locked = !!value.locked;
  if (value.maxAge !== undefined) {
    if (value.maxAge !== null && !AGES.includes(value.maxAge)) throw httpError(400, `Choose an age limit of ${AGES.join(", ")} or none.`);
    next.maxAge = value.maxAge;
  }
  if (value.avatar !== undefined) {
    if (value.avatar !== null && !AVATARS.includes(value.avatar)) throw httpError(400, "Choose one of the avatars.");
    next.avatar = value.avatar;
  }
  if (next.kids) { next.hideAdult = true; if (next.maxAge === null || next.maxAge > 12) next.maxAge = 12; }
  return next;
}

export function ratingAge(rating) {
  const r = String(rating || "").trim().toUpperCase().replace(/^[A-Z]{2}\//, "");
  if (!r) return undefined;
  const known = { G: 0, "TV-Y": 0, "TV-G": 0, U: 0, AL: 0, ALL: 0, "0": 0, "TV-Y7": 7, "TV-Y7-FV": 7, PG: 9, "TV-PG": 9, "PG-13": 13, "TV-14": 14, R: 17, "TV-MA": 17, "NC-17": 18, X: 18, XXX: 18, AO: 18, UR: undefined, NR: undefined, "NOT RATED": undefined, UNRATED: undefined };
  if (r in known) return known[r];
  const digits = /(?:^|[^\d])(\d{1,2})(?:\+|A|\s|$)/.exec(r);
  return digits ? Number(digits[1]) : undefined;
}

const ADULT = /(?:^|[^a-z])(adult|adults|xxx|porn|porno|erotic|erotica|18\+|for adults|hentai|playboy|hustler|brazzers)(?:[^a-z]|$)/i;
export function isAdult(item) {
  if (/^(?:[a-z]{2}\/)?(X|XXX|AO|NC-17)$/i.test(String(item.contentRating || "").trim())) return true;
  return [item.category, item.categoryLabel, item.title, item.subtitle, ...(item.genres || [])].some(text => text && ADULT.test(String(text)));
}

export function allowed(item, rules) {
  if (!rules) return true;
  if ((rules.hideAdult || rules.kids) && isAdult(item)) return false;
  if (rules.maxAge !== null && rules.maxAge !== undefined && ["movie", "series", "episode"].includes(item.type)) {
    const age = ratingAge(item.contentRating || (item.type === "episode" ? rules.seriesRating : undefined));
    if (age !== undefined) return age <= rules.maxAge;
    return !rules.kids;
  }
  return true;
}

export const restricts = rules => !!rules && (rules.kids || rules.hideAdult || (rules.maxAge !== null && rules.maxAge !== undefined));

const mediaLike = value => value && typeof value === "object" && typeof value.id === "string" && typeof value.type === "string" && typeof value.title === "string";
const guideChannel = value => value && typeof value === "object" && typeof value.name === "string" && Array.isArray(value.airings);
export function filterPayload(value, rules, depth = 0) {
  if (depth > 5 || !value || typeof value !== "object") return value;
  const hidden = entry => mediaLike(entry) ? !allowed(entry, rules) : guideChannel(entry) && !allowed({ type: "live", title: entry.name, category: entry.source }, rules);
  if (Array.isArray(value)) return value.filter(entry => !hidden(entry) && !hidden(entry?.item)).map(entry => filterPayload(entry, rules, depth + 1));
  if (Array.isArray(value.categories) && (rules.kids || rules.hideAdult))
    value = { ...value, categories: value.categories.filter(c => !(c && ADULT.test(String(c.name || c.label || c.id || "")))) };
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, hidden(entry) ? null : filterPayload(entry, rules, depth + 1)]));
}

export function hashCode(code) {
  if (!/^\d{4,8}$/.test(String(code ?? ""))) throw httpError(400, "Use a code of 4 to 8 digits.");
  const salt = randomBytes(16);
  return `scrypt:${salt.toString("hex")}:${scryptSync(String(code), salt, 32).toString("hex")}`;
}
export function codeMatches(stored, code) {
  const [, salt, hash] = String(stored || "").split(":");
  if (!salt || !hash || typeof code !== "string" || !/^\d{4,8}$/.test(code)) return false;
  return timingSafeEqual(Buffer.from(hash, "hex"), scryptSync(code, Buffer.from(salt, "hex"), 32));
}
