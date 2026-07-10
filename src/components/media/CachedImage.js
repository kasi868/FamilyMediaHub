import React from "react";
import { Image } from "expo-image";

export default function CachedImage({
  source,
  placeholder,
  transition = 80,
  contentFit = "cover",
  cachePolicy = "memory-disk",
  ...props
}) {
  const sourceUri = typeof source === "string" ? source : source?.uri;
  const nextSource =
    source && typeof source === "object"
      ? source
      : { uri: sourceUri };

  return (
    <Image
      {...props}
      source={nextSource}
      placeholder={placeholder}
      transition={transition}
      contentFit={props.resizeMode === "contain" ? "contain" : contentFit}
      cachePolicy={cachePolicy}
    />
  );
}
