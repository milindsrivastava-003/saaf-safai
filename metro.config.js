// Learn more https://docs.expo.dev/guides/customizing-metro
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// `.onnx` is not an asset type Metro knows about, so without this the
// bundled models resolve as JavaScript modules and the build fails. Adding
// the extension is what lets `require('../../assets/models/*.onnx')` return
// an asset the native side can open — which is also what keeps the model
// on-device and offline, rather than fetched at runtime.
config.resolver.assetExts.push('onnx');

module.exports = config;
