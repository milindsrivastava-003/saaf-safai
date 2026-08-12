const { withMainApplication } = require('expo/config-plugins');

/**
 * Registers onnxruntime-react-native's ReactPackage in MainApplication.
 *
 * The library ships no `react-native.config.js`, and Expo's autolinking
 * reports `"packages": []` for it — so Gradle compiles the module and
 * packages its .so files, but the ReactPackage is never registered. The
 * symptom is `NativeModules.Onnxruntime` being null, which makes the
 * library's top-level `Module.install()` throw
 * "Cannot read property 'install' of null" and kill the JS bundle at startup.
 *
 * This has to be a config plugin rather than a hand edit: `/android` is
 * gitignored (managed prebuild workflow), so editing MainApplication.kt
 * directly would be silently discarded on a fresh clone or
 * `expo prebuild --clean`, and the app would break again with no trace of
 * why in the repository.
 */
const PACKAGE_LINE = '          add(ai.onnxruntime.reactnative.OnnxruntimePackage())';

const ANCHOR = 'PackageList(this).packages.apply {';

const withOnnxruntimePackage = (config) =>
  withMainApplication(config, (cfg) => {
    const { modResults } = cfg;

    if (modResults.language !== 'kt') {
      throw new Error(
        '[withOnnxruntimePackage] expected a Kotlin MainApplication; ' +
          `got "${modResults.language}". Update this plugin before shipping.`,
      );
    }

    // Idempotent: prebuild may run repeatedly over an existing android dir.
    if (modResults.contents.includes('OnnxruntimePackage()')) return cfg;

    if (!modResults.contents.includes(ANCHOR)) {
      // Fail loudly rather than produce a build that crashes at startup with
      // an error that looks unrelated to autolinking.
      throw new Error(
        `[withOnnxruntimePackage] could not find "${ANCHOR}" in MainApplication.kt. ` +
          'The Expo template changed — update this plugin.',
      );
    }

    modResults.contents = modResults.contents.replace(
      ANCHOR,
      `${ANCHOR}\n` +
        '          // Registered manually: onnxruntime-react-native is not\n' +
        '          // picked up by autolinking (see plugins/withOnnxruntimePackage.js).\n' +
        PACKAGE_LINE,
    );

    return cfg;
  });

module.exports = withOnnxruntimePackage;
