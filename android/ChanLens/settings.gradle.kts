// 阿里云镜像了 Google Maven，国内直连 dl.google.com 下载依赖很慢，故放在首位
pluginManagement {
    repositories {
        maven("https://maven.aliyun.com/repository/google/")
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                // 注意是 androidx.* 而非 androidx：AGP 的 databinding-compiler-common
                // 就在这个前缀下，写死 includeGroup("androidx") 会漏掉它导致解析失败
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        maven("https://maven.aliyun.com/repository/google/")
        google()
        mavenCentral()
    }
}

rootProject.name = "ChanLens"
include(":app")
