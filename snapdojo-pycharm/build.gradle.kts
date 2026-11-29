plugins {
    id("java")
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "dev.snapdojo"
version = providers.gradleProperty("pluginVersion").get()

repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}

dependencies {
    intellijPlatform {
        // A local IDE install keeps the build offline-friendly (no multi-GB download).
        // Works with PyCharm, IntelliJ IDEA, etc.: the plugin only needs the base platform.
        local(file(providers.gradleProperty("localIdePath").get()))
    }
}

java {
    // 2026.3 platform classes are Java 25 bytecode, so the plugin targets Java 25 too
    sourceCompatibility = JavaVersion.VERSION_25
    targetCompatibility = JavaVersion.VERSION_25
}

tasks.withType<JavaCompile>().configureEach { options.encoding = "UTF-8"; options.compilerArgs.add("-Xlint:deprecation") }

intellijPlatform {
    buildSearchableOptions = false
    pluginConfiguration {
        id = "dev.snapdojo.pycharm"
        name = "SnapDojo"
        version = project.version.toString()
        ideaVersion {
            sinceBuild = "263"
            untilBuild = provider { null }
        }
    }
}

// `./gradlew runIde -PopenProject=/path/to/folder` opens that folder in the sandbox IDE
tasks.named<org.jetbrains.intellij.platform.gradle.tasks.RunIdeTask>("runIde") {
    providers.gradleProperty("openProject").orNull?.let { args(it) }
}
