# App Store Screenshots by AppLaunchFlow

Export your App Store and Google Play screenshots in CI. The action renders the screenshot set you saved in [AppLaunchFlow](https://www.applaunchflow.com/), checks every file and saves the folders [Fastlane](https://fastlane.tools/) expects.

```yaml
- uses: ynnickw/applaunchflow-action@v1
  with:
    api-key: ${{ secrets.APPLAUNCHFLOW_API_KEY }}
    project-id: 3f2b8c1e-5a47-4d0f-9b6e-2c7d1a9e4f30
    formats: ios.phone.6.9, android.phone
    languages: en, de
```

You get:

```text
store-screenshots/
  manifest.json
  fastlane/
    screenshots/en-US/01_APP_IPHONE_67.png
    metadata/android/en-US/images/phoneScreenshots/01_phoneScreenshots.png
```

## Set up

1. Design your [App Store screenshots](https://www.applaunchflow.com/app-store-screenshot-generator) in AppLaunchFlow and save the languages you need.
2. In the project, open **Developer API** and create an API key with **Write** access. For less access, open **Advanced permissions** and pick `exports:read` and `exports:write`.
3. Add the key to your GitHub repository as a secret named `APPLAUNCHFLOW_API_KEY`.
4. Copy the project ID from the address of your project: `dashboard.applaunchflow.com/app/<project ID>`.

API exports need an active AppLaunchFlow subscription and count toward its monthly API exports.

## Upload with Fastlane

```yaml
name: Store screenshots
on: workflow_dispatch
permissions:
  contents: read
jobs:
  screenshots:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7

      - id: screenshots
        uses: ynnickw/applaunchflow-action@v1
        with:
          api-key: ${{ secrets.APPLAUNCHFLOW_API_KEY }}
          project-id: 3f2b8c1e-5a47-4d0f-9b6e-2c7d1a9e4f30
          formats: |
            ios.phone.6.9
            ios.tablet.13
            android.phone
          languages: |
            en
            de

      - uses: actions/upload-artifact@v7
        with:
          name: store-screenshots
          path: ${{ steps.screenshots.outputs.output-path }}

      - name: Upload to App Store Connect
        env:
          SCREENSHOTS: ${{ steps.screenshots.outputs.ios-path }}
        run: >
          fastlane run upload_to_app_store
          screenshots_path:"$SCREENSHOTS"
          skip_binary_upload:true skip_metadata:true
          overwrite_screenshots:true force:true

      - name: Upload to Google Play
        env:
          METADATA: ${{ steps.screenshots.outputs.android-path }}
        run: >
          fastlane run upload_to_play_store
          metadata_path:"$METADATA"
          skip_upload_apk:true skip_upload_aab:true
          skip_upload_metadata:true skip_upload_changelogs:true
          skip_upload_images:true
```

The upload steps need Fastlane and your own store credentials. Fastlane explains both for [App Store Connect](https://docs.fastlane.tools/app-store-connect-api/) and [Google Play](https://docs.fastlane.tools/actions/supply/).

## Inputs

| Input | Required | What it does |
| --- | --- | --- |
| `api-key` | Yes | AppLaunchFlow API key. |
| `project-id` | Yes | Project to export. |
| `formats` | Yes | Store sizes, separated by commas or new lines. |
| `languages` | Yes | Saved languages, separated by commas or new lines. |
| `variant-id` | No | Screenshot set to export. Default: the active set. |
| `output` | No | New folder for the files. Default: `store-screenshots`. |
| `release-id` | No | Runs with the same name reuse the same export. Default: the workflow run. |
| `timeout-minutes` | No | How long to wait, from 1 to 120. Default: `30`. |

**App Store sizes:** `ios.phone.6.9`, `ios.phone.6.5`, `ios.phone.6.3`, `ios.phone.6.1`, `ios.phone.duo-inner`, `ios.phone.duo-outer`, `ios.tablet.13`, `ios.tablet.12.9`, `ios.tablet.11`, `ios.tablet.10.5`

**Google Play sizes:** `android.phone`, `android.tablet7`, `android.tablet10`

**Languages:** the codes AppLaunchFlow uses, such as `en`, `en-GB`, `de`, `fr`, `es`, `es-MX`, `pt-BR`, `ja` or `zh-CN`. The export folders get the store codes, so `en` becomes `en-US`.

## Outputs

| Output | Value |
| --- | --- |
| `render-id` | ID of the export. |
| `screenshot-count` | Number of screenshots saved. |
| `output-path` | Folder that holds the export. |
| `ios-path` | Folder for `screenshots_path` in Fastlane. |
| `android-path` | Folder for `metadata_path` in Fastlane. |

## Good to know

- **Re-running a failed job does not use another export.** The same workflow run continues the export it started.
- **To export new changes, start a new run.** This also applies after you fix a project whose export failed. With a fixed `release-id`, change its value as well.
- **Nothing is overwritten.** The action stops if the output folder already has files in it.
- **Every file is checked** against the size and checksum in the export before it is saved.

## Help

[API reference](https://dashboard.applaunchflow.com/docs/api) · [Screenshots in GitHub Actions, step by step](https://www.applaunchflow.com/blog/app-store-screenshots-github-actions) · [App Store screenshot sizes](https://www.applaunchflow.com/app-store-screenshot-sizes)

MIT License
