import type { ImageSourcePropType } from "react-native";

/** Metro returns an image id. Next's asset loader returns a source URL. */
export function defaultBrandSource(): ImageSourcePropType {
  const asset = require("../../design/illustrations/app-icon-void.png");
  if (typeof asset === "number") return asset;
  const image = asset.default ?? asset;
  return image.src ? { uri: image.src } : image;
}

export function wordmarkSource(): ImageSourcePropType {
  const asset = require("../../design/dist/wordmark.png");
  if (typeof asset === "number") return asset;
  const image = asset.default ?? asset;
  return image.src ? { uri: image.src } : image;
}

export function voidAvatarSource(): ImageSourcePropType {
  const asset = require("./assets/void.png");
  if (typeof asset === "number") return asset;
  const image = asset.default ?? asset;
  return image.src ? { uri: image.src } : image;
}
