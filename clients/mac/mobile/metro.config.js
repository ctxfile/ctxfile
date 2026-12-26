const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// The protocol and its encryption are shared with the station, one folder up.
config.watchFolders = [path.resolve(__dirname, "../shared")];
config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")];
// The shared folder would otherwise find the Mac app's packages first.
config.resolver.disableHierarchicalLookup = false;

module.exports = config;
