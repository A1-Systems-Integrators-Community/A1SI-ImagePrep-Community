// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What electron-builder makes: the installers of the three systems. Code, not JSON, for one reason: who the app is comes
// from build/identity.json (tools/modules.mjs), and JSON can't read a file. Everything else here is plain data.
const identity = require('./tools/modules.mjs').identity();

module.exports = {
  appId: identity.appId,
  productName: identity.name,
  extraMetadata: {
    name: identity.linuxName,
    productName: identity.name,
    desktopName: `${identity.linuxName}.desktop`,
    description: identity.name,
  },
  directories: {
    buildResources: 'build.generated',
    output: 'release',
  },
  files: ['dist/**/*', 'package.json', '!dist/dev'],
  extraResources: [
    {
      from: 'engine-stage',
      to: 'engine',
    },
    {
      from: 'engine-stage/node_modules',
      to: 'engine/node_modules',
      filter: ['**/*'],
    },
    {
      from: '../frontend/dist',
      to: 'ui',
    },
    {
      from: 'build.generated/terms.txt',
      to: 'terms.txt',
    },
    {
      from: 'build.generated/terms.json',
      to: 'terms.json',
    },
    {
      from: 'build.generated/icons/png',
      to: 'icons',
      filter: ['16x16.png', '32x32.png', '48x48.png', '64x64.png', '512x512.png'],
    },
  ],
  asar: true,
  npmRebuild: false,
  publish: null,
  afterPack: 'build.generated/after-pack.cjs',
  electronFuses: {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false,
    resetAdHocDarwinSignature: true,
  },
  mac: {
    category: 'public.app-category.photography',
    identity: null,
    target: ['dmg'],
    hardenedRuntime: true,
    entitlements: 'build.generated/entitlements.mac.plist',
    entitlementsInherit: 'build.generated/entitlements.mac.plist',
    icon: 'build.generated/icons/icon.icns',
    extraResources: [
      {
        from: 'build.generated/icons/tray',
        to: 'icons',
      },
    ],
    extendInfo: {
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'ImagePrep Library',
          CFBundleTypeRole: 'Viewer',
          LSHandlerRank: identity.macFileRank,
          LSItemContentTypes: ['com.a1si.imageprep.library'],
          CFBundleTypeIconFile: 'icon.icns',
        },
      ],
      UTExportedTypeDeclarations: [
        {
          UTTypeIdentifier: 'com.a1si.imageprep.library',
          UTTypeDescription: 'ImagePrep Library',
          UTTypeConformsTo: ['public.data'],
          UTTypeTagSpecification: {
            'public.filename-extension': ['imageprep'],
          },
        },
      ],
    },
  },
  win: {
    target: ['nsis'],
    icon: 'build.generated/icons/icon.ico',
    fileAssociations: [
      {
        ext: 'imageprep',
        name: identity.windowsFileType,
        description: 'ImagePrep library',
      },
    ],
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    license: 'build.generated/terms.txt',
    installerIcon: 'build.generated/icons/icon.ico',
    uninstallerIcon: 'build.generated/icons/icon.ico',
    installerHeaderIcon: 'build.generated/icons/icon.ico',
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: identity.name,
    uninstallDisplayName: identity.name,
  },
  linux: {
    category: 'Graphics',
    maintainer: 'A1 Systems Integrators LLC <support@a1si.com>',
    target: ['deb'],
    executableArgs: ['%f'],
    fileAssociations: [
      {
        ext: 'imageprep',
        description: 'ImagePrep library',
        mimeType: 'application/x-imageprep-library',
      },
    ],
    icon: 'build.generated/icons/png',
    executableName: identity.linuxName,
    syncDesktopName: true,
    synopsis: 'Batch image processing',
    description: `${identity.name} resizes, converts, crops and prepares images in batches, on your own computer.`,
    desktop: {
      entry: {
        Name: identity.name,
        Comment: 'Batch image processing',
        Categories: 'Graphics;Photography;',
      },
    },
  },
  copyright: 'Copyright (c) 2025-2026 A1 Systems Integrators LLC',
  dmg: {
    title: `${identity.name} \${version}`,
    icon: 'build.generated/icons/icon.icns',
    license: 'build.generated/terms.txt',
  },
};
