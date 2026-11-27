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
  application_project.save
end
