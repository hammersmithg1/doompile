# Ensure the generated application waits for all React Native products. Xcode's
# implicit static-library inference is insufficient for these generated projects.
require 'xcodeproj'

def integrate_native_dependencies!(installer, root)
  application_project = Xcodeproj::Project.open(File.join(root, 'Doompile.xcodeproj'))
  pods_project = installer.pods_project
  application = application_project.targets.find { |target| target.name == 'Doompile' }
  aggregate = pods_project.targets.find { |target| target.name == 'Pods-Doompile' }
  raise 'Missing application or Pods aggregate target' unless application && aggregate
  unless application_project.reference_for_path(pods_project.path)
    application_project.main_group.new_reference(pods_project.path)
  end
  application.add_dependency(aggregate)
  driver = application_project.targets.find { |target| target.name == 'DoompileUITests' }
  if driver && driver.build_configurations.any? { |config| config.base_configuration_reference&.path&.include?('Pods-Doompile') }
    raise 'The UI test driver must not inherit application Pods or link the Hermes runtime'
  end
  # RN installs these compiler wrappers at project scope. Only the application
  # has a Pods xcconfig defining PODS_ROOT, which those wrappers require. The
  # separate XCTest driver must keep the SDK's ordinary compiler and linker.
  compiler_settings = %w[CC CXX LD LDPLUSPLUS CCACHE_BINARY]
  application_project.build_configurations.each do |project_config|
    next unless project_config.build_settings['CC']&.include?('ccache-clang')
    app_config = application.build_configurations.find { |config| config.name == project_config.name }
    raise "Missing application configuration #{project_config.name}" unless app_config
    compiler_settings.each do |key|
      value = project_config.build_settings.delete(key)
      app_config.build_settings[key] = value if value
    end
  end
  # Xcode 26 omits implicit compiler defaults from -showBuildSettings. Spell out
  # the driver's normal SDK tools so its independent toolchain is verifiable.
  driver&.build_configurations&.each do |config|
    %w[CC LD].each { |key| config.build_settings[key] = '$(DT_TOOLCHAIN_DIR)/usr/bin/clang' }
    %w[CXX LDPLUSPLUS].each { |key| config.build_settings[key] = '$(DT_TOOLCHAIN_DIR)/usr/bin/clang++' }
  end
  if ENV['USE_CCACHE'] == '1'
    # Xcode compiler tasks receive project build settings, not the full job env.
    base = ENV['CCACHE_BASEDIR'] || File.expand_path('../..', root)
    directory = ENV['CCACHE_DIR'] || File.join(base, '.agents/local/ccache')
    [application_project, pods_project].each do |project|
      project.build_configurations.each do |config|
        config.build_settings['CCACHE_DIR'] = directory
        config.build_settings['CCACHE_BASEDIR'] = base
        config.build_settings['CCACHE_MAXSIZE'] = '1G'
      end
    end
    pods_project.save
  end
  application_project.save
end
