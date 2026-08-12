/**
 * Explicit autolinking for onnxruntime-react-native.
 *
 * The package ships no `react-native.config.js` of its own, so React
 * Native 0.86's autolinking never discovers its `OnnxruntimePackage` — it
 * compiled the native code (Gradle built the module and packaged its .so
 * files) but never registered the ReactPackage. The visible symptom is
 * `NativeModules.Onnxruntime` being null, which made the library's
 * top-level `Module.install()` throw "Cannot read property 'install' of
 * null" and take the whole JS bundle down at startup.
 *
 * Declaring it here registers the package properly instead of working
 * around a missing native module.
 */
module.exports = {
  dependencies: {
    'onnxruntime-react-native': {
      platforms: {
        android: {
          sourceDir: './node_modules/onnxruntime-react-native/android',
          packageImportPath: 'import ai.onnxruntime.reactnative.OnnxruntimePackage;',
          packageInstance: 'new OnnxruntimePackage()',
        },
      },
    },
  },
};
