#!/usr/bin/env python3
"""Generate deterministic thin Apple hosts and the independent Watch companion.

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
    info['NSCalendarsFullAccessUsageDescription'] = 'Doompile показывает события в расписании и добавляет ваши встречи со ссылкой на заметку в выбранный календарь.'
    entitlements = dict(link_entitlements)
    if mac:
        sys.path.insert(0, str(root))
        from update_configuration import update_configuration, release_build_number
        info.update(update_configuration())
        entitlements['com.apple.security.personal-information.calendars'] = True
        info.update({'NSMicrophoneUsageDescription': 'Doompile записывает голосовые заметки и встречи по вашей команде.', 'NSPrincipalClass': 'NSApplication', 'LSMinimumSystemVersion': '$(MACOSX_DEPLOYMENT_TARGET)', 'NSHighResolutionCapable': True, 'SUEnableInstallerLauncherService': True})
        entitlements.update({'com.apple.security.device.audio-input': True, 'com.apple.security.network.client': True, 'com.apple.security.temporary-exception.mach-lookup.global-name': ['$(PRODUCT_BUNDLE_IDENTIFIER)-spks', '$(PRODUCT_BUNDLE_IDENTIFIER)-spki']})
        if os.environ.get('DOOMPILE_MACOS_HOST_SANDBOX', '1') != '0':
            entitlements['com.apple.security.app-sandbox'] = True
            entitlements['com.apple.security.files.user-selected.read-write'] = True
    else:
        info['NSContactsUsageDescription'] = 'Выбирайте людей для заметок и задач. Контакты остаются на iPhone, пока вы не добавите их в заметку.'
        info['UIApplicationShortcutItems'] = [
            {'UIApplicationShortcutItemType': 'app.doompile.' + action, 'UIApplicationShortcutItemTitle': title, 'UIApplicationShortcutItemIconSymbolName': symbol}
            for action, title, symbol in [('capture', 'Быстрая заметка', 'square.and.pencil'), ('photo', 'Добавить фото', 'photo'), ('meeting', 'Новая встреча', 'calendar.badge.plus')]
        ]
        info.update({'NSMicrophoneUsageDescription': 'Doompile записывает голосовые заметки и встречи по вашей команде.', 'UIBackgroundModes': ['audio'], 'LSRequiresIPhoneOS': True, 'ITSAppUsesNonExemptEncryption': False,
                     'UILaunchScreen': {'UIColorName': 'LaunchBackground'},
                     'UISupportedInterfaceOrientations': ['UIInterfaceOrientationPortrait', 'UIInterfaceOrientationLandscapeLeft', 'UIInterfaceOrientationLandscapeRight'],
                     'UIRequiredDeviceCapabilities': ['arm64'],
                     'UIViewControllerBasedStatusBarAppearance': False})
        entitlements['com.apple.security.application-groups'] = ['group.app.doompile']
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
        if value not in files:
            files.append(value)
        return value
    def phase(name, kind, refs):
        build_files = [obj('build:' + name + ref, 'PBXBuildFile', fileRef=ref) for ref in refs]
        return obj(name, kind, buildActionMask='2147483647', files=arr(build_files), runOnlyForDeploymentPostprocessing='0')
    def configs(target, settings):
        values = []
        for name in ['Debug', 'Release']:
            build = {**settings, 'ONLY_ACTIVE_ARCH': 'YES' if name == 'Debug' else 'NO', 'SWIFT_OPTIMIZATION_LEVEL': q('-Onone' if name == 'Debug' else '-O'), 'DEBUG_INFORMATION_FORMAT': q('dwarf-with-dsym'), 'SWIFT_ACTIVE_COMPILATION_CONDITIONS': q('DEBUG $(inherited)' if name == 'Debug' else '$(inherited)'), 'GCC_PREPROCESSOR_DEFINITIONS': q('DEBUG=1 $(inherited)' if name == 'Debug' else '$(inherited)')}
            values.append(obj('config:' + target + name, 'XCBuildConfiguration', buildSettings='{' + ' '.join(k + ' = ' + v + ';' for k, v in build.items()) + '}', name=q(name)))
        return obj('configs:' + target, 'XCConfigurationList', buildConfigurations=arr(values), defaultConfigurationIsVisible='0', defaultConfigurationName=q('Release'))

    app_source = file('Doompile/' + ('DoompileApp.swift' if mac else 'AppDelegate.swift'), 'sourcecode.swift')
    sources = [app_source, file('../native/DPEditor.mm', 'sourcecode.cpp.objcpp'), file('../native/NotesStorage.mm', 'sourcecode.cpp.objcpp'), file('../native/AudioRecordingStore.swift', 'sourcecode.swift'), file('../native/DPAudioRecorder.swift', 'sourcecode.swift'), file('../native/DPAudioRecorder.mm', 'sourcecode.cpp.objcpp')]
    sources.extend([file('../native/DPCalendar.swift', 'sourcecode.swift'), file('../native/DPCalendar.mm', 'sourcecode.cpp.objcpp')])
    if not mac:
        sources.extend([file('../native/DPContacts.swift', 'sourcecode.swift'), file('../native/DPContacts.mm', 'sourcecode.cpp.objcpp')])
    sources.extend([file('../native/DPInbox.swift', 'sourcecode.swift'), file('../native/DPInbox.mm', 'sourcecode.cpp.objcpp')])
    sources.extend([file('../native/DPPhotos.swift', 'sourcecode.swift'), file('../native/DPPhotos.mm', 'sourcecode.cpp.objcpp')])
    sources.extend([file('../native/DPFiles.swift', 'sourcecode.swift'), file('../native/DPFiles.mm', 'sourcecode.cpp.objcpp')])
    photo_source = file('../native/PhotoData.swift', 'sourcecode.swift')
    sources.append(photo_source)
    if not mac:
        shared_inbox = file('Share/SharedInbox.swift', 'sourcecode.swift')
        sources.extend([shared_inbox, file('Doompile/DPSharedInbox.swift', 'sourcecode.swift'),
                        file('Doompile/DPSharedInbox.mm', 'sourcecode.cpp.objcpp')])
        sources.append(file('Doompile/DPBackLayer.mm', 'sourcecode.cpp.objcpp'))
        sources.append(file('Doompile/DoompileWatchTransport.swift', 'sourcecode.swift'))
        sources.append(file('../native/DPAgenticSearch.mm', 'sourcecode.cpp.objcpp'))
    resources = [file('Doompile/Assets.xcassets', 'folder.assetcatalog'),
                 file('../../packages/design/BrandAssets.xcassets', 'folder.assetcatalog'),
                 file('Doompile/Bundle', 'folder')]
    if not mac:
        # CocoaPods merges RN's required reasons into this host manifest. Keep
        # the tracked declaration immutable; the generated copy is not a source
        # input. Extension and Watch manifests remain independent resources.
        privacy_output = root / '.build/privacy/PrivacyInfo.xcprivacy'
        privacy_output.parent.mkdir(parents=True, exist_ok=True)
        privacy_output.write_bytes((root / 'PrivacyInfo.xcprivacy').read_bytes())
        resources.append(file('.build/privacy/PrivacyInfo.xcprivacy', 'text.xml'))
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
        'OTHER_LDFLAGS': q('$(inherited) -ObjC -framework WebKit -framework Security -framework EventKit'),
        'ASSETCATALOG_COMPILER_APPICON_NAME': q('AppIcon'),
        'LD_RUNPATH_SEARCH_PATHS': q('$(inherited) @executable_path/../Frameworks' if mac else '$(inherited) @executable_path/Frameworks'),
    }
    deployment = {'MACOSX_DEPLOYMENT_TARGET': '14.0', 'SDKROOT': 'macosx', 'ENABLE_HARDENED_RUNTIME': 'YES'} if mac else {'SDKROOT': 'iphoneos', 'SUPPORTED_PLATFORMS': q('iphoneos iphonesimulator'), 'IPHONEOS_DEPLOYMENT_TARGET': '17.0', 'TARGETED_DEVICE_FAMILY': q('1'), 'PROVISIONING_PROFILE_SPECIFIER': q('$(DOOMPILE_PROFILE_APP)')}
    settings.update(deployment)
    if not mac:
        settings['OTHER_LDFLAGS'] = q('$(inherited) -ObjC -framework WebKit -framework Security -framework SafariServices -framework EventKit -framework Contacts')
    packages, package_products, framework_files = [], [], []
    if mac:
        sparkle = obj('package:Sparkle', 'XCRemoteSwiftPackageReference', repositoryURL=q('https://github.com/sparkle-project/Sparkle'), requirement='{kind = exactVersion; version = 2.10.0;}')
        product = obj('product:Sparkle', 'XCSwiftPackageProductDependency', package=sparkle, productName=q('Sparkle'))
        framework_files.append(obj('link:Sparkle', 'PBXBuildFile', productRef=product))
        packages.append(sparkle)
        package_products.append(product)
    frameworks = obj('frameworks:app', 'PBXFrameworksBuildPhase', buildActionMask='2147483647', files=arr(framework_files), runOnlyForDeploymentPostprocessing='0')
    app_phases = [phase('sources:app', 'PBXSourcesBuildPhase', sources), frameworks, phase('resources:app', 'PBXResourcesBuildPhase', resources)]
    app_dependencies, watch_targets, watch_products = [], [], []
    extension_targets, extension_products = [], []
    if not mac:
        search_root = root / 'GigaSearch'
        search_root.mkdir(parents=True, exist_ok=True)
        search_source = REPO / 'apps/ios/GigaSearch'
        if not (search_source / 'Resources/manifest.json').is_file():
            raise ValueError('Missing Safari search extension manifest: apps/ios/GigaSearch/Resources/manifest.json')
        search_info = {
            'CFBundleDevelopmentRegion': 'ru', 'CFBundleExecutable': '$(EXECUTABLE_NAME)',
            'CFBundleIdentifier': '$(PRODUCT_BUNDLE_IDENTIFIER)', 'CFBundleInfoDictionaryVersion': '6.0',
            'CFBundleName': '$(PRODUCT_NAME)', 'CFBundleDisplayName': 'Agentic Search',
            'CFBundlePackageType': 'XPC!', 'CFBundleShortVersionString': '$(MARKETING_VERSION)',
            'CFBundleVersion': '$(CURRENT_PROJECT_VERSION)', 'DoompileBuildCommit': commit,
            'ITSAppUsesNonExemptEncryption': False,
            'NSExtension': {
                'NSExtensionPointIdentifier': 'com.apple.Safari.web-extension',
                'NSExtensionPrincipalClass': '$(PRODUCT_MODULE_NAME).SafariWebExtensionHandler',
            },
        }
        (search_root / 'Info.plist').write_bytes(plistlib.dumps(search_info, sort_keys=False))
        search_entitlements = {'com.apple.security.application-groups': ['group.app.doompile']}
        (search_root / 'GigaSearch.entitlements').write_bytes(plistlib.dumps(search_entitlements, sort_keys=False))
        file('GigaSearch/Info.plist', 'text.plist.xml')
        file('GigaSearch/GigaSearch.entitlements', 'text.plist.entitlements')
        search_product = obj('product:gigasearch', 'PBXFileReference', explicitFileType=q('wrapper.app-extension'), includeInIndex='0', path=q('DoompileGigaSearch.appex'), sourceTree=q('BUILT_PRODUCTS_DIR'))
        search_settings = {
            **deployment, 'PRODUCT_BUNDLE_IDENTIFIER': q('app.doompile.safari'),
            'PRODUCT_NAME': q('$(TARGET_NAME)'), 'INFOPLIST_FILE': q('GigaSearch/Info.plist'),
            'CODE_SIGN_ENTITLEMENTS': q('GigaSearch/GigaSearch.entitlements'),
            'CODE_SIGN_STYLE': q('$(DOOMPILE_SIGNING_STYLE)'), 'DOOMPILE_SIGNING_STYLE': q('Automatic'),
            'SWIFT_VERSION': '5.0', 'SWIFT_STRICT_CONCURRENCY': q('minimal'),
            'CURRENT_PROJECT_VERSION': q(build_number), 'MARKETING_VERSION': settings['MARKETING_VERSION'],
            'GENERATE_INFOPLIST_FILE': 'NO', 'APPLICATION_EXTENSION_API_ONLY': 'YES', 'SKIP_INSTALL': 'YES',
            'LD_RUNPATH_SEARCH_PATHS': q('$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks'),
        }
        search_settings['PROVISIONING_PROFILE_SPECIFIER'] = q('$(DOOMPILE_PROFILE_SAFARI)')
        search_sources = [file(os.path.relpath(search_source / 'SafariWebExtensionHandler.swift', root), 'sourcecode.swift')]
        # Safari expects manifest.json at the extension bundle root. Preserve nested
        # resource folders while copying the top-level files directly into it.
        search_resources = [file(os.path.relpath(search_source / 'PrivacyInfo.xcprivacy', root), 'text.xml')]
        for resource in sorted((search_source / 'Resources').iterdir()):
            kind = 'folder' if resource.is_dir() else {'.js': 'sourcecode.javascript', '.json': 'text.json', '.html': 'text.html', '.css': 'text.css', '.png': 'image.png'}.get(resource.suffix, 'text')
            search_resources.append(file(os.path.relpath(resource, root), kind))
        search = obj('target:gigasearch', 'PBXNativeTarget', buildConfigurationList=configs('gigasearch', search_settings), buildPhases=arr([phase('sources:gigasearch', 'PBXSourcesBuildPhase', search_sources), phase('frameworks:gigasearch', 'PBXFrameworksBuildPhase', []), phase('resources:gigasearch', 'PBXResourcesBuildPhase', search_resources)]), buildRules='()', dependencies='()', name=q('DoompileGigaSearch'), productName=q('DoompileGigaSearch'), productReference=search_product, productType=q('com.apple.product-type.app-extension'))
        search_proxy = obj('proxy:gigasearch', 'PBXContainerItemProxy', containerPortal=ident('project'), proxyType='1', remoteGlobalIDString=search, remoteInfo=q('DoompileGigaSearch'))
        app_dependencies.append(obj('dependency:gigasearch', 'PBXTargetDependency', target=search, targetProxy=search_proxy))
        embed_search = obj('embed:gigasearch', 'PBXBuildFile', fileRef=search_product, settings='{ATTRIBUTES = (RemoveHeadersOnCopy,);}')
        app_phases.append(obj('phase:embedgigasearch', 'PBXCopyFilesBuildPhase', buildActionMask='2147483647', dstPath=q(''), dstSubfolderSpec='13', files=arr([embed_search]), name=q('Embed GigaChat Search'), runOnlyForDeploymentPostprocessing='0'))
        extension_targets.append(search)
        extension_products.append(search_product)

        share_root = root / 'Share'
        share_root.mkdir(parents=True, exist_ok=True)
        share_info = {
            **search_info, 'CFBundleDisplayName': 'Doompile',
            'NSExtension': {
                'NSExtensionPointIdentifier': 'com.apple.share-services',
                'NSExtensionPrincipalClass': '$(PRODUCT_MODULE_NAME).ShareViewController',
                'NSExtensionAttributes': {'NSExtensionActivationRule': {
                    'NSExtensionActivationSupportsText': True,
                    'NSExtensionActivationSupportsWebURLWithMaxCount': 1,
                    'NSExtensionActivationSupportsImageWithMaxCount': 1,
                }},
            },
        }
        (share_root / 'Info.plist').write_bytes(plistlib.dumps(share_info, sort_keys=False))
        (share_root / 'Share.entitlements').write_bytes(plistlib.dumps({
            'com.apple.security.application-groups': ['group.app.doompile'],
        }))
        file('Share/Info.plist', 'text.plist.xml')
        file('Share/Share.entitlements', 'text.plist.entitlements')
        share_product = obj('product:share', 'PBXFileReference', explicitFileType=q('wrapper.app-extension'),
                            includeInIndex='0', path=q('DoompileShare.appex'), sourceTree=q('BUILT_PRODUCTS_DIR'))
        share_settings = {
            **search_settings, 'PRODUCT_BUNDLE_IDENTIFIER': q('app.doompile.share'),
            'INFOPLIST_FILE': q('Share/Info.plist'), 'CODE_SIGN_ENTITLEMENTS': q('Share/Share.entitlements'),
            'PROVISIONING_PROFILE_SPECIFIER': q('$(DOOMPILE_PROFILE_SHARE)'),
        }
        share_sources = [shared_inbox, photo_source, file('Share/ShareViewController.swift', 'sourcecode.swift')]
        share = obj('target:share', 'PBXNativeTarget', buildConfigurationList=configs('share', share_settings),
                    buildPhases=arr([phase('sources:share', 'PBXSourcesBuildPhase', share_sources),
                                     phase('frameworks:share', 'PBXFrameworksBuildPhase', [])]),
                    buildRules='()', dependencies='()', name=q('DoompileShare'), productName=q('DoompileShare'),
                    productReference=share_product, productType=q('com.apple.product-type.app-extension'))
        share_proxy = obj('proxy:share', 'PBXContainerItemProxy', containerPortal=ident('project'), proxyType='1',
                          remoteGlobalIDString=share, remoteInfo=q('DoompileShare'))
        app_dependencies.append(obj('dependency:share', 'PBXTargetDependency', target=share, targetProxy=share_proxy))
        embed_share = obj('embed:share', 'PBXBuildFile', fileRef=share_product, settings='{ATTRIBUTES = (RemoveHeadersOnCopy,);}')
        app_phases.append(obj('phase:embedshare', 'PBXCopyFilesBuildPhase', buildActionMask='2147483647', dstPath=q(''),
                              dstSubfolderSpec='13', files=arr([embed_share]), name=q('Embed Share'),
                              runOnlyForDeploymentPostprocessing='0'))
        extension_targets.append(share)
        extension_products.append(share_product)
    if not mac:
        watch_root = REPO / 'apps/watch'
        watch_catalog = watch_root / 'DoompileWatch/Assets.xcassets'
        for asset in ('Contents.json', 'AppIcon.appiconset/Contents.json', 'AppIcon.appiconset/app-1024.png', 'RecordingAccent.colorset/Contents.json'):
            if not (watch_catalog / asset).is_file():
                raise ValueError('Missing generated Watch asset; run npm run shared:generate: ' + asset)
        (watch_root / 'DoompileWatchWidgets').mkdir(parents=True, exist_ok=True)
        version = json.loads((REPO / 'package.json').read_text())['version']
        watch_info = {
            'CFBundleDevelopmentRegion': 'ru', 'CFBundleExecutable': '$(EXECUTABLE_NAME)',
            'CFBundleIdentifier': '$(PRODUCT_BUNDLE_IDENTIFIER)', 'CFBundleInfoDictionaryVersion': '6.0',
            'CFBundleName': '$(PRODUCT_NAME)', 'CFBundleDisplayName': 'Doompile',
            'CFBundlePackageType': 'APPL', 'CFBundleShortVersionString': '$(MARKETING_VERSION)',
            'CFBundleVersion': '$(CURRENT_PROJECT_VERSION)', 'DoompileBuildCommit': commit,
            'WKApplication': True, 'WKCompanionAppBundleIdentifier': bundle,
            'WKRunsIndependentlyOfCompanionApp': True,
            'NSMicrophoneUsageDescription': 'Doompile записывает встречи микрофоном Apple Watch по вашей команде.',
            'UIBackgroundModes': ['audio'],
            'CFBundleURLTypes': [{'CFBundleURLName': 'app.doompile.watchkitapp', 'CFBundleTypeRole': 'Editor', 'CFBundleURLSchemes': ['doompile-watch']}],
        }
        widget_info = {key: value for key, value in watch_info.items() if key.startswith('CFBundle') or key == 'DoompileBuildCommit'}
        widget_info.update(CFBundlePackageType='XPC!', CFBundleDisplayName='Запись встречи', NSExtension={'NSExtensionPointIdentifier': 'com.apple.widgetkit-extension'})
        widget_info.pop('CFBundleURLTypes', None)
        (watch_root / 'DoompileWatch/Info.plist').write_bytes(plistlib.dumps(watch_info, sort_keys=False))
        (watch_root / 'DoompileWatchWidgets/Info.plist').write_bytes(plistlib.dumps(widget_info, sort_keys=False))
        watch_product = obj('product:watch', 'PBXFileReference', explicitFileType=q('wrapper.application'), includeInIndex='0', path=q('DoompileWatch.app'), sourceTree=q('BUILT_PRODUCTS_DIR'))
        widget_product = obj('product:watchwidget', 'PBXFileReference', explicitFileType=q('wrapper.app-extension'), includeInIndex='0', path=q('DoompileWatchWidgets.appex'), sourceTree=q('BUILT_PRODUCTS_DIR'))
        watch_ui_product = obj('product:watchui', 'PBXFileReference', explicitFileType=q('wrapper.cfbundle'), includeInIndex='0', path=q('DoompileWatchUITests.xctest'), sourceTree=q('BUILT_PRODUCTS_DIR'))
        watch_products.extend([watch_product, widget_product, watch_ui_product])
        watch_common = {
            'PRODUCT_NAME': q('$(TARGET_NAME)'), 'CODE_SIGN_STYLE': q('$(DOOMPILE_SIGNING_STYLE)'),
            'DOOMPILE_SIGNING_STYLE': q('Automatic'), 'SWIFT_VERSION': '5.0', 'SWIFT_STRICT_CONCURRENCY': q('minimal'),
            'CURRENT_PROJECT_VERSION': q(build_number), 'MARKETING_VERSION': q(version),
            'SDKROOT': 'watchos', 'SUPPORTED_PLATFORMS': q('watchos watchsimulator'),
            'WATCHOS_DEPLOYMENT_TARGET': '10.0', 'TARGETED_DEVICE_FAMILY': q('4'),
            'ENABLE_USER_SCRIPT_SANDBOXING': 'NO', 'GENERATE_INFOPLIST_FILE': 'NO',
            'LD_RUNPATH_SEARCH_PATHS': q('$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks'),
        }
        widget_settings = {**watch_common, 'PRODUCT_BUNDLE_IDENTIFIER': q('app.doompile.watchkitapp.widgets'),
            'INFOPLIST_FILE': q('../watch/DoompileWatchWidgets/Info.plist'), 'SKIP_INSTALL': 'YES',
            'APPLICATION_EXTENSION_API_ONLY': 'YES', 'PROVISIONING_PROFILE_SPECIFIER': q('$(DOOMPILE_PROFILE_WATCH_WIDGET)')}
        widget_sources = [file('../watch/DoompileWatchWidgets/MeetingRecordingWidget.swift', 'sourcecode.swift')]
        widget = obj('target:watchwidget', 'PBXNativeTarget', buildConfigurationList=configs('watchwidget', widget_settings), buildPhases=arr([phase('sources:watchwidget', 'PBXSourcesBuildPhase', widget_sources), phase('frameworks:watchwidget', 'PBXFrameworksBuildPhase', [])]), buildRules='()', dependencies='()', name=q('DoompileWatchWidgets'), productName=q('DoompileWatchWidgets'), productReference=widget_product, productType=q('com.apple.product-type.app-extension'))
        widget_proxy = obj('proxy:watchwidget', 'PBXContainerItemProxy', containerPortal=ident('project'), proxyType='1', remoteGlobalIDString=widget, remoteInfo=q('DoompileWatchWidgets'))
        widget_dependency = obj('dependency:watchwidget', 'PBXTargetDependency', target=widget, targetProxy=widget_proxy)
        embed_widget_file = obj('embed:watchwidget', 'PBXBuildFile', fileRef=widget_product, settings='{ATTRIBUTES = (RemoveHeadersOnCopy,);}')
        embed_widget = obj('phase:embedwatchwidget', 'PBXCopyFilesBuildPhase', buildActionMask='2147483647', dstPath=q(''), dstSubfolderSpec='13', files=arr([embed_widget_file]), name=q('Embed Watch Widgets'), runOnlyForDeploymentPostprocessing='0')
        watch_settings = {**watch_common, 'PRODUCT_BUNDLE_IDENTIFIER': q('app.doompile.watchkitapp'),
            'INFOPLIST_FILE': q('../watch/DoompileWatch/Info.plist'), 'SKIP_INSTALL': 'YES',
            'ASSETCATALOG_COMPILER_APPICON_NAME': q('AppIcon'), 'PROVISIONING_PROFILE_SPECIFIER': q('$(DOOMPILE_PROFILE_WATCH_APP)')}
        watch_sources = [file('../native/AudioRecordingStore.swift', 'sourcecode.swift')]
        watch_sources += [file('../watch/DoompileWatch/' + name, 'sourcecode.swift') for name in ['DoompileWatchApp.swift', 'WatchRecordingModel.swift', 'StartMeetingRecordingIntent.swift']]
        watch_resources = [file('../watch/DoompileWatch/Assets.xcassets', 'folder.assetcatalog'), file('../watch/DoompileWatch/PrivacyInfo.xcprivacy', 'text.xml')]
        watch = obj('target:watch', 'PBXNativeTarget', buildConfigurationList=configs('watch', watch_settings), buildPhases=arr([phase('sources:watch', 'PBXSourcesBuildPhase', watch_sources), phase('frameworks:watch', 'PBXFrameworksBuildPhase', []), phase('resources:watch', 'PBXResourcesBuildPhase', watch_resources), embed_widget]), buildRules='()', dependencies=arr([widget_dependency]), name=q('DoompileWatch'), productName=q('DoompileWatch'), productReference=watch_product, productType=q('com.apple.product-type.application'))
        watch_proxy = obj('proxy:watch', 'PBXContainerItemProxy', containerPortal=ident('project'), proxyType='1', remoteGlobalIDString=watch, remoteInfo=q('DoompileWatch'))
        app_dependencies.append(obj('dependency:watch', 'PBXTargetDependency', target=watch, targetProxy=watch_proxy))
        embed_watch_file = obj('embed:watch', 'PBXBuildFile', fileRef=watch_product, settings='{ATTRIBUTES = (RemoveHeadersOnCopy,);}')
        app_phases.append(obj('phase:embedwatch', 'PBXCopyFilesBuildPhase', buildActionMask='2147483647', dstPath=q('$(CONTENTS_FOLDER_PATH)/Watch'), dstSubfolderSpec='16', files=arr([embed_watch_file]), name=q('Embed Watch Content'), runOnlyForDeploymentPostprocessing='0'))
        watch_ui_settings = {**watch_common, 'PRODUCT_BUNDLE_IDENTIFIER': q('app.doompile.watchkitapp.uitests'), 'TEST_TARGET_NAME': q('DoompileWatch'), 'GENERATE_INFOPLIST_FILE': 'YES'}
        watch_ui_source = file('../watch/WatchUITests.swift', 'sourcecode.swift')
        watch_ui_dependency = obj('dependency:watchui', 'PBXTargetDependency', target=watch, targetProxy=watch_proxy)
        watch_ui = obj('target:watchui', 'PBXNativeTarget', buildConfigurationList=configs('watchui', watch_ui_settings), buildPhases=arr([phase('sources:watchui', 'PBXSourcesBuildPhase', [watch_ui_source]), phase('frameworks:watchui', 'PBXFrameworksBuildPhase', [])]), buildRules='()', dependencies=arr([watch_ui_dependency]), name=q('DoompileWatchUITests'), productName=q('DoompileWatchUITests'), productReference=watch_ui_product, productType=q('com.apple.product-type.bundle.ui-testing'))
        watch_targets.extend([watch, widget, watch_ui])
    app = obj('target:app', 'PBXNativeTarget', buildConfigurationList=configs('app', settings), buildPhases=arr(app_phases), buildRules='()', dependencies=arr(app_dependencies), packageProductDependencies=arr(package_products), name=q('Doompile'), productName=q('Doompile'), productReference=app_product, productType=q('com.apple.product-type.application'))
    ui_settings = {'PRODUCT_BUNDLE_IDENTIFIER': q(bundle + '.uitests'), 'PRODUCT_NAME': q('$(TARGET_NAME)'), 'GENERATE_INFOPLIST_FILE': 'YES', 'SWIFT_VERSION': '5.0', 'TEST_TARGET_NAME': q('Doompile'), 'CODE_SIGN_STYLE': q('Automatic'), **{k:v for k,v in deployment.items() if k != 'PROVISIONING_PROFILE_SPECIFIER'}}
    proxy = obj('proxy:ui', 'PBXContainerItemProxy', containerPortal=ident('project'), proxyType='1', remoteGlobalIDString=app, remoteInfo=q('Doompile'))
    dependency = obj('dependency:ui', 'PBXTargetDependency', target=app, targetProxy=proxy)
    ui_phases = [phase('sources:ui', 'PBXSourcesBuildPhase', [ui_source]), phase('frameworks:ui', 'PBXFrameworksBuildPhase', [])]
    if preview_tests:
        ui_phases.append(phase('resources:ui', 'PBXResourcesBuildPhase', [file('../native/fixtures/browser-compat.mp4', 'file')]))
    ui = obj('target:ui', 'PBXNativeTarget', buildConfigurationList=configs('ui', ui_settings), buildPhases=arr(ui_phases), buildRules='()', dependencies=arr([dependency]), name=q('DoompileUITests'), productName=q('DoompileUITests'), productReference=ui_product, productType=q('com.apple.product-type.bundle.ui-testing'))
    products = obj('products', 'PBXGroup', children=arr([app_product, ui_product] + watch_products + extension_products), name=q('Products'), sourceTree=q('<group>'))
    main = obj('main', 'PBXGroup', children=arr(files + [products]), sourceTree=q('<group>'))
    project_settings = {'CLANG_ENABLE_MODULES': 'YES', 'CLANG_ENABLE_OBJC_ARC': 'YES', 'CLANG_CXX_LANGUAGE_STANDARD': q('c++20'), **{k:v for k,v in deployment.items() if k not in ['PROVISIONING_PROFILE_SPECIFIER', 'TARGETED_DEVICE_FAMILY']}}
    project = obj('project', 'PBXProject', attributes='{LastUpgradeCheck = 2620; BuildIndependentTargetsInParallel = YES;}', buildConfigurationList=configs('project', project_settings), compatibilityVersion=q('Xcode 14.0'), developmentRegion=q('ru'), hasScannedForEncodings='0', knownRegions='(ru, en, Base,)', mainGroup=main, productRefGroup=products, projectDirPath=q(''), projectRoot=q(''), packageReferences=arr(packages), targets=arr([app, ui] + watch_targets + extension_targets))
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
    if not mac:
        watch_reference = f'<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{watch}" BuildableName="DoompileWatch.app" BlueprintName="DoompileWatch" ReferencedContainer="container:Doompile.xcodeproj"/>'
        watch_ui_reference = f'<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{watch_ui}" BuildableName="DoompileWatchUITests.xctest" BlueprintName="DoompileWatchUITests" ReferencedContainer="container:Doompile.xcodeproj"/>'
        (scheme_dir / 'DoompileWatch.xcscheme').write_text(f'''<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="2620" version="1.3">
 <BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES"><BuildActionEntries><BuildActionEntry buildForTesting="YES" buildForRunning="YES" buildForProfiling="YES" buildForArchiving="YES" buildForAnalyzing="YES">{watch_reference}</BuildActionEntry></BuildActionEntries></BuildAction>
 <TestAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv="YES" systemAttachmentLifetime="keepAlways"><Testables><TestableReference skipped="NO">{watch_ui_reference}</TestableReference></Testables></TestAction>
 <LaunchAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" launchStyle="0" useCustomWorkingDirectory="NO" ignoresPersistentStateOnLaunch="NO"><BuildableProductRunnable runnableDebuggingMode="0">{watch_reference}</BuildableProductRunnable></LaunchAction>
 <ProfileAction buildConfiguration="Release" shouldUseLaunchSchemeArgsEnv="YES"><BuildableProductRunnable runnableDebuggingMode="0">{watch_reference}</BuildableProductRunnable></ProfileAction>
 <AnalyzeAction buildConfiguration="Debug"/><ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="YES"/>
</Scheme>
''')
    print(f'Generated {platform} React Native host: {bundle}; Watch companion included.' if not mac else f'Generated macOS React Native host: {bundle}.')


if __name__ == '__main__':
    generate(sys.argv[1])
