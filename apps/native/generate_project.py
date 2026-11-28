#!/usr/bin/env python3
"""Generate deterministic single-target React Native Apple projects on Linux or macOS.

CocoaPods integrates the platform's matching RN runtime after this step. App bundle
identities, brand icons and the Sparkle update channel survive the product reset.
"""
from pathlib import Path
import hashlib
import json
import os
import plistlib
import subprocess
import sys

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'infra'))
from apple_links import link_configuration


def generate(platform):
    mac = platform == 'macos'
    root = REPO / 'apps' / platform
    bundle = 'app.doompile.macos' if mac else 'app.doompile'
    commit = os.environ.get('DOOMPILE_BUILD_COMMIT') or os.environ.get('GITHUB_SHA') or subprocess.run(['git', 'rev-parse', '--short=12', 'HEAD'], cwd=REPO, capture_output=True, text=True).stdout.strip() or 'development'
    info, link_entitlements = link_configuration(previous=os.environ.get('DOOMPILE_PREVIOUS_PUBLIC_URL'))
    info.update({
        'DoompileBuildCommit': commit,
        'CFBundleDevelopmentRegion': 'ru', 'CFBundleExecutable': '$(EXECUTABLE_NAME)',
        'CFBundleIdentifier': '$(PRODUCT_BUNDLE_IDENTIFIER)', 'CFBundleInfoDictionaryVersion': '6.0',
        'CFBundleName': '$(PRODUCT_NAME)', 'CFBundleDisplayName': 'Doompile',
        'CFBundlePackageType': 'APPL', 'CFBundleShortVersionString': '$(MARKETING_VERSION)',
        'CFBundleVersion': '$(CURRENT_PROJECT_VERSION)',
        'NSAppTransportSecurity': {'NSAllowsLocalNetworking': True},
        'RCTNewArchEnabled': True,
        'CFBundleURLTypes': [{'CFBundleURLName': bundle, 'CFBundleURLSchemes': ['doompile']}],
    })
    entitlements = {'com.apple.security.application-groups': ['group.app.doompile'], **link_entitlements}
    if mac:
        sys.path.insert(0, str(root))
        from update_configuration import update_configuration, release_build_number
        info.update(update_configuration())
        info.update({'NSPrincipalClass': 'NSApplication', 'LSMinimumSystemVersion': '$(MACOSX_DEPLOYMENT_TARGET)', 'NSHighResolutionCapable': True, 'SUEnableInstallerLauncherService': True})
        entitlements.update({'com.apple.security.app-sandbox': True, 'com.apple.security.network.client': True, 'com.apple.security.temporary-exception.mach-lookup.global-name': ['$(PRODUCT_BUNDLE_IDENTIFIER)-spks', '$(PRODUCT_BUNDLE_IDENTIFIER)-spki']})
    else:
        info.update({'LSRequiresIPhoneOS': True, 'ITSAppUsesNonExemptEncryption': False,
                     'UILaunchScreen': {'UIColorName': 'LaunchBackground'},
                     'UISupportedInterfaceOrientations': ['UIInterfaceOrientationPortrait', 'UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight'],
                     'UIRequiredDeviceCapabilities': ['arm64'],
                     'UIViewControllerBasedStatusBarAppearance': False})
        entitlements['keychain-access-groups'] = ['$(AppIdentifierPrefix)app.doompile.shared']
    (root / 'Doompile/Info.plist').write_bytes(plistlib.dumps(info, sort_keys=False))
    if mac:
        (root / 'Doompile/Info-Release.plist').write_bytes(plistlib.dumps(info, sort_keys=False))
    (root / 'Doompile/App.entitlements').write_bytes(plistlib.dumps(entitlements, sort_keys=False))

    objects = {}
    def ident(name): return hashlib.sha1((platform + ':' + name).encode()).hexdigest()[:24].upper()
    def q(value): return json.dumps(str(value))
    def arr(values): return '(' + ', '.join(values) + ',)' if values else '()'
    def obj(key, isa, **values):
        identifier = ident(key)
        objects[identifier] = '{isa = ' + isa + '; ' + ' '.join(k + ' = ' + v + ';' for k, v in values.items()) + ' };'
        return identifier
    files = []
    def file(path, kind):
        value = obj('file:' + path, 'PBXFileReference', lastKnownFileType=q(kind), path=q(path), sourceTree=q('<group>'))
        files.append(value)
        return value
    def phase(name, kind, refs):
        build_files = [obj('build:' + name + ref, 'PBXBuildFile', fileRef=ref) for ref in refs]
        return obj(name, kind, buildActionMask='2147483647', files=arr(build_files), runOnlyForDeploymentPostprocessing='0')
    def configs(target, settings):
        values = []
        for name in ['Debug', 'Release']:
            build = {**settings, 'ONLY_ACTIVE_ARCH': 'YES' if name == 'Debug' else 'NO', 'SWIFT_OPTIMIZATION_LEVEL': q('-Onone' if name == 'Debug' else '-O'), 'DEBUG_INFORMATION_FORMAT': q('dwarf-with-dsym'), 'SWIFT_ACTIVE_COMPILATION_CONDITIONS': q('DEBUG $(inherited)' if name == 'Debug' else '$(inherited)')}
            values.append(obj('config:' + target + name, 'XCBuildConfiguration', buildSettings='{' + ' '.join(k + ' = ' + v + ';' for k, v in build.items()) + '}', name=q(name)))
        return obj('configs:' + target, 'XCConfigurationList', buildConfigurations=arr(values), defaultConfigurationIsVisible='0', defaultConfigurationName=q('Release'))

    app_source = file('Doompile/' + ('DoompileApp.swift' if mac else 'AppDelegate.swift'), 'sourcecode.swift')
    sources = [app_source, file('../native/DPEditor.mm', 'sourcecode.cpp.objcpp'), file('../native/NotesStorage.mm', 'sourcecode.cpp.objcpp')]
    resources = [file('Doompile/Assets.xcassets', 'folder.assetcatalog'),
                 file('../../packages/design/BrandAssets.xcassets', 'folder.assetcatalog'),
                 file('Doompile/Bundle', 'folder')]
    file('Doompile/Info.plist', 'text.plist.xml')
    file('Doompile/App.entitlements', 'text.plist.entitlements')
    # Preview uses a short independent driver. Production validation keeps the
    # complete NotesTests suite and never consumes cached preview products.
    preview_tests = os.environ.get('DOOMPILE_PREVIEW_UI_TESTS') == '1'
    ui_source = file('../native/' + ('PreviewTests.swift' if preview_tests else 'NotesTests.swift'), 'sourcecode.swift')
    app_product = obj('product:app', 'PBXFileReference', explicitFileType=q('wrapper.application'), includeInIndex='0', path=q('Doompile.app'), sourceTree=q('BUILT_PRODUCTS_DIR'))
    ui_product = obj('product:ui', 'PBXFileReference', explicitFileType=q('wrapper.cfbundle'), includeInIndex='0', path=q('DoompileUITests.xctest'), sourceTree=q('BUILT_PRODUCTS_DIR'))
    build_number = '1'
    if mac and (os.environ.get('DOOMPILE_MACOS_BUILD_NUMBER') or os.environ.get('GITHUB_RUN_NUMBER') or os.environ.get('DOOMPILE_MACOS_BUILD_SERIES')):
        build_number = release_build_number()
    settings = {
        'PRODUCT_BUNDLE_IDENTIFIER': q(bundle), 'PRODUCT_NAME': q('$(TARGET_NAME)'),
        'INFOPLIST_FILE': q('Doompile/Info.plist'), 'CODE_SIGN_ENTITLEMENTS': q('Doompile/App.entitlements'),
        'CODE_SIGN_STYLE': q('$(DOOMPILE_SIGNING_STYLE)'), 'DOOMPILE_SIGNING_STYLE': q('Automatic'),
        'SWIFT_VERSION': '5.0', 'SWIFT_STRICT_CONCURRENCY': q('minimal'),
        'CLANG_ENABLE_MODULES': 'YES', 'CLANG_ENABLE_OBJC_ARC': 'YES', 'CLANG_CXX_LANGUAGE_STANDARD': q('c++20'),
        'CURRENT_PROJECT_VERSION': q(build_number), 'MARKETING_VERSION': q(json.loads((REPO / 'package.json').read_text())['version']),
        'ENABLE_USER_SCRIPT_SANDBOXING': 'NO', 'GENERATE_INFOPLIST_FILE': 'NO',
        'OTHER_LDFLAGS': q('$(inherited) -ObjC -framework WebKit -framework Security'),
        'ASSETCATALOG_COMPILER_APPICON_NAME': q('AppIcon'),
        'LD_RUNPATH_SEARCH_PATHS': q('$(inherited) @executable_path/../Frameworks' if mac else '$(inherited) @executable_path/Frameworks'),
    }
    deployment = {'MACOSX_DEPLOYMENT_TARGET': '14.0', 'SDKROOT': 'macosx', 'ENABLE_HARDENED_RUNTIME': 'YES'} if mac else {'SDKROOT': 'iphoneos', 'SUPPORTED_PLATFORMS': q('iphoneos iphonesimulator'), 'IPHONEOS_DEPLOYMENT_TARGET': '17.0', 'TARGETED_DEVICE_FAMILY': q('1'), 'PROVISIONING_PROFILE_SPECIFIER': q('$(DOOMPILE_PROFILE_APP)')}
    settings.update(deployment)
    packages, package_products, framework_files = [], [], []
    if mac:
        sparkle = obj('package:Sparkle', 'XCRemoteSwiftPackageReference', repositoryURL=q('https://github.com/sparkle-project/Sparkle'), requirement='{kind = exactVersion; version = 2.10.0;}')
        product = obj('product:Sparkle', 'XCSwiftPackageProductDependency', package=sparkle, productName=q('Sparkle'))
        framework_files.append(obj('link:Sparkle', 'PBXBuildFile', productRef=product))
        packages.append(sparkle)
        package_products.append(product)
    frameworks = obj('frameworks:app', 'PBXFrameworksBuildPhase', buildActionMask='2147483647', files=arr(framework_files), runOnlyForDeploymentPostprocessing='0')
    app = obj('target:app', 'PBXNativeTarget', buildConfigurationList=configs('app', settings), buildPhases=arr([phase('sources:app', 'PBXSourcesBuildPhase', sources), frameworks, phase('resources:app', 'PBXResourcesBuildPhase', resources)]), buildRules='()', dependencies='()', packageProductDependencies=arr(package_products), name=q('Doompile'), productName=q('Doompile'), productReference=app_product, productType=q('com.apple.product-type.application'))
    ui_settings = {'PRODUCT_BUNDLE_IDENTIFIER': q(bundle + '.uitests'), 'PRODUCT_NAME': q('$(TARGET_NAME)'), 'GENERATE_INFOPLIST_FILE': 'YES', 'SWIFT_VERSION': '5.0', 'TEST_TARGET_NAME': q('Doompile'), 'CODE_SIGN_STYLE': q('Automatic'), **{k:v for k,v in deployment.items() if k != 'PROVISIONING_PROFILE_SPECIFIER'}}
    proxy = obj('proxy:ui', 'PBXContainerItemProxy', containerPortal=ident('project'), proxyType='1', remoteGlobalIDString=app, remoteInfo=q('Doompile'))
    dependency = obj('dependency:ui', 'PBXTargetDependency', target=app, targetProxy=proxy)
    ui = obj('target:ui', 'PBXNativeTarget', buildConfigurationList=configs('ui', ui_settings), buildPhases=arr([phase('sources:ui', 'PBXSourcesBuildPhase', [ui_source]), phase('frameworks:ui', 'PBXFrameworksBuildPhase', [])]), buildRules='()', dependencies=arr([dependency]), name=q('DoompileUITests'), productName=q('DoompileUITests'), productReference=ui_product, productType=q('com.apple.product-type.bundle.ui-testing'))
    products = obj('products', 'PBXGroup', children=arr([app_product, ui_product]), name=q('Products'), sourceTree=q('<group>'))
    main = obj('main', 'PBXGroup', children=arr(files + [products]), sourceTree=q('<group>'))
    project_settings = {'CLANG_ENABLE_MODULES': 'YES', 'CLANG_ENABLE_OBJC_ARC': 'YES', 'CLANG_CXX_LANGUAGE_STANDARD': q('c++20'), **{k:v for k,v in deployment.items() if k not in ['PROVISIONING_PROFILE_SPECIFIER', 'TARGETED_DEVICE_FAMILY']}}
    project = obj('project', 'PBXProject', attributes='{LastUpgradeCheck = 2620; BuildIndependentTargetsInParallel = YES;}', buildConfigurationList=configs('project', project_settings), compatibilityVersion=q('Xcode 14.0'), developmentRegion=q('ru'), hasScannedForEncodings='0', knownRegions='(ru, en, Base,)', mainGroup=main, productRefGroup=products, projectDirPath=q(''), projectRoot=q(''), packageReferences=arr(packages), targets=arr([app, ui]))
    project_dir = root / 'Doompile.xcodeproj'
    project_dir.mkdir(exist_ok=True)
    (project_dir / 'project.pbxproj').write_text('// !$*UTF8*$!\n{ archiveVersion = 1; classes = {}; objectVersion = 56; objects = {\n' + '\n'.join(k + ' = ' + v for k,v in objects.items()) + '\n}; rootObject = ' + project + '; }\n')
    scheme_dir = project_dir / 'xcshareddata/xcschemes'
    scheme_dir.mkdir(parents=True, exist_ok=True)
    reference = f'<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{app}" BuildableName="Doompile.app" BlueprintName="Doompile" ReferencedContainer="container:Doompile.xcodeproj"/>'
    ui_reference = f'<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{ui}" BuildableName="DoompileUITests.xctest" BlueprintName="DoompileUITests" ReferencedContainer="container:Doompile.xcodeproj"/>'
    (scheme_dir / 'Doompile.xcscheme').write_text(f'''<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="2620" version="1.3">
 <BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES"><BuildActionEntries><BuildActionEntry buildForTesting="YES" buildForRunning="YES" buildForProfiling="YES" buildForArchiving="YES" buildForAnalyzing="YES">{reference}</BuildActionEntry></BuildActionEntries></BuildAction>
 <TestAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv="YES" systemAttachmentLifetime="keepAlways"><Testables><TestableReference skipped="NO">{ui_reference}</TestableReference></Testables></TestAction>
 <LaunchAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" launchStyle="0" useCustomWorkingDirectory="NO" ignoresPersistentStateOnLaunch="NO"><BuildableProductRunnable runnableDebuggingMode="0">{reference}</BuildableProductRunnable></LaunchAction>
 <ProfileAction buildConfiguration="Release" shouldUseLaunchSchemeArgsEnv="YES" savedToolIdentifier="" useCustomWorkingDirectory="NO"><BuildableProductRunnable runnableDebuggingMode="0">{reference}</BuildableProductRunnable></ProfileAction>
 <AnalyzeAction buildConfiguration="Debug"/><ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="YES"/>
</Scheme>
''')
    print(f'Generated {platform} React Native host: {bundle}; no extensions.')


if __name__ == '__main__':
    generate(sys.argv[1])
