import { httpError } from "./security.js";

const MAX = 2000;
const keys = (value, label) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX || value.some(k => typeof k !== "string" || !k || k.length > 400))
    throw httpError(400, `${label} must be a list of up to ${MAX} names.`);
  return [...new Set(value)];
};

export const emptyLiveLayout = () => ({ hiddenCategories: [], hiddenChannels: [], categoryOrder: [], channelOrder: {} });

export function validateLiveLayout(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw httpError(400, "Send the Live TV layout.");
  const order = value.channelOrder ?? {};
  if (!order || typeof order !== "object" || Array.isArray(order) || Object.keys(order).length > 500)
    throw httpError(400, "Channel order must list at most 500 categories.");
  const layout = {
    hiddenCategories: keys(value.hiddenCategories, "Hidden categories"),
    hiddenChannels: keys(value.hiddenChannels, "Hidden channels"),
    categoryOrder: keys(value.categoryOrder, "Category order"),
    channelOrder: Object.fromEntries(Object.entries(order).map(([category, list]) => [category.slice(0, 400), keys(list, "Channel order")]).filter(([, list]) => list.length)),
  };
  if (Buffer.byteLength(JSON.stringify(layout)) > 512_000) throw httpError(400, "The Live TV layout is too large.");
  return layout;
}
