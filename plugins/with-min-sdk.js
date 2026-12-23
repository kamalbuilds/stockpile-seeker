const { withProjectBuildGradle } = require('expo/config-plugins');

// expo-root-project only sets ext.minSdkVersion when it is not already defined, so define it first.
module.exports = (config, minSdk = 28) =>
  withProjectBuildGradle(config, (c) => {
    if (!c.modResults.contents.includes('ext.minSdkVersion')) {
      c.modResults.contents = c.modResults.contents.replace(
        'apply plugin: "expo-root-project"',
        `ext.minSdkVersion = ${minSdk}\napply plugin: "expo-root-project"`,
      );
    }
    return c;
  });
