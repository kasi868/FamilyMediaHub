// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  {
    ignores: [
      "dist/*",
      "temp-export-check*/**",
      "ZoomableMedia.js",
      "src/screens/media/GalleryScreen-original.js",
    ],
  },
  expoConfig,
  {
    rules: {
      "import/no-unresolved": ["error", { ignore: ["^@expo/vector-icons$"] }],
    },
  }
]);
