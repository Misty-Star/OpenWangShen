import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { platformFormInPage } from "../src/platforms.ts";
import { checkMokaUpload, readMokaFileNames } from "../src/moka-upload.ts";
import { operateWidget, readWidgetValue } from "../src/widgets.ts";

const examples = [
  {
    site: "Moka",
    html: `<div class="apply-blocks-hash">
      <div class="blockTitle-x"><span class="text-x">教育背景</span></div>
      ${[1, 2].map(() => '<div class="apply-fields-x"><div class="apply-field-x"><span class="title-x">学校</span><div class="ctrl-x"><input placeholder="请输入"></div></div></div>').join("")}
    </div>`,
    fields: [
      ["学校", "教育背景", "0"],
      ["学校", "教育背景", "1"],
    ],
  },
  {
    site: "Feishu",
    html: `<div><div class="createFormSection-left"><div class="createFormSection-text">实习经历</div></div>
      <div class="createFormSection-formList">${[1, 2].map(() => '<div class="resumeEditForm-item"><div class="atsx-form-item"><div class="atsx-form-item-label"><label>单位</label></div><input></div></div>').join("")}</div></div>`,
    fields: [
      ["单位", "实习经历", "0"],
      ["单位", "实习经历", "1"],
    ],
  },
  {
    site: "ByteDance",
    html: `<div><div class="applyFormModuleWrapper-left"><b class="applyFormModuleWrapper-text">教育经历</b></div>
      <div class="apply-form-array-card__x"><div class="ud-formily-item" data-form-field-id="degree" data-form-field-i18n-name="学历">
      <div class="ud__select"><div class="ud__select__selector"><span class="ud__select__selector__selectItem">本科</span></div></div></div></div></div>`,
    fields: [["学历", "教育经历", "0"]],
  },
  {
    site: "Hotjob",
    html: `<div class="resume-content-wrap"><form class="ant-form"><div class="form-cell"><div class="tit-wrap"><div class="tit"><p>项目经历</p></div></div><div class="form-cell-right">${[1, 2].map((i) => '<div class="form-cell-inner"><div id="project-' + i + '"><div class="ant-form-item-label"><label><span class="labelRequired">*</span>名称<span class="remarkShow">请填写全称</span></label></div><input></div></div>').join("")}</div></div></form></div>`,
    fields: [
      ["名称", "项目经历", "0"],
      ["名称", "项目经历", "1"],
    ],
  },
];

for (const { site, html, fields } of examples) {
  test(
    site + " reads labels from the field and assigns each record its index",
    async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        await page.setContent('<nav><input placeholder="搜索"></nav>' + html);
        await page.evaluate(platformFormInPage);
        await page.evaluate(platformFormInPage);
        const recognized = await page
          .locator("[data-fj-platform-label]")
          .evaluateAll((nodes) =>
            nodes.map((node) => [
              node.getAttribute("data-fj-platform-label"),
              node.getAttribute("data-fj-section"),
              node.getAttribute("data-fj-index"),
            ]),
          );
        assert.deepEqual(recognized, fields);
        if (site === "ByteDance") {
          assert.equal(
            await page
              .locator('[data-fj-kind="picker"] [data-fj-selected]')
              .textContent(),
            "本科",
          );
        }
      } finally {
        await browser.close();
      }
    },
  );
}

test("Feishu splits telephone and date range components, and selects a portaled calling code", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<div><div class="createFormSection-left"><span class="createFormSection-text">个人信息</span></div>
      <div class="atsx-form-item"><div class="atsx-form-item-label"><label>手机号</label></div>
        <div class="atsx-select"><button class="atsx-select-selection">选择</button></div><input type="tel"></div>
      <div class="atsx-form-item"><div class="atsx-form-item-label"><label>在校时间</label></div>
        <div class="throne-biz-date-range-picker-wrapper"><input><input></div></div></div>
      <script>document.querySelector('button').onclick = () => {
        const menu = document.createElement('div'); menu.className = 'atsx-select-dropdown';
        menu.innerHTML = '<div class="atsx-select-dropdown-menu-item">+86</div>';
        document.body.append(menu); menu.firstChild.onclick = () => {
          document.querySelector('button').innerHTML = '<span class="atsx-select-selection-selected-value">+86</span>';
          menu.remove();
        };
      }</script>`);
    await page.evaluate(platformFormInPage);
    assert.deepEqual(
      await page
        .locator("[data-fj-platform-label]")
        .evaluateAll((nodes) =>
          nodes.map((el) => el.getAttribute("data-fj-platform-label")),
        ),
      ["手机号（区号）", "手机号", "在校时间（开始）", "在校时间（结束）"],
    );
    const result = await operateWidget(
      page,
      page.locator('[data-fj-kind="picker"]'),
      "+86",
    );
    assert.equal(result.current, "+86");
    assert.equal(await page.locator('input[type="tel"]').inputValue(), "");
  } finally {
    await browser.close();
  }
});

test("Moka annotates bilingual required fields and reads a composite award date", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div class="apply-blocks-x">
        <div class="blockTitle-x"><span class="text-x">获奖情况 / Awards</span></div>
        <div class="apply-fields-x">
          <div class="apply-field-x"><span class="title-x"><b class="required-asterisk-x">*</b>获奖时间 / Award Date</span>
            <div class="ctrl-x">
              <div class="sd-Select-container-x"><button>年</button></div>
              <div class="sd-Select-container-x"><button>月</button></div>
            </div>
          </div>
          <div class="apply-field-x"><span class="title-x"><b class="required-asterisk-x">*</b>签名</span>
            <div class="ctrl-x"><canvas></canvas></div>
          </div>
        </div>
      </div>
      <script>
        for (const [index, button] of [...document.querySelectorAll('button')].entries()) {
          button.onclick = () => {
            if (button.parentElement.querySelector('[aria-selected]')) return;
            const dropdown = document.createElement('div');
            dropdown.className = 'sd-Dropdown-dropdown-x';
            const option = document.createElement('div');
            option.className = 'sd-Menu-content-item-x';
            option.textContent = index === 0 ? '2025年' : '6月';
            option.onclick = () => {
              const selected = document.createElement('span');
              selected.setAttribute('aria-selected', 'true');
              selected.textContent = option.textContent;
              button.append(selected);
              dropdown.remove();
            };
            dropdown.append(option);
            button.parentElement.append(dropdown);
          };
        }
      </script>`);
    await page.evaluate(platformFormInPage);
    await page.evaluate(platformFormInPage);
    const date = page.locator('[data-fj-moka-date="0"]');
    assert.equal(await date.getAttribute("data-fj-platform-label"), "获奖日期");
    assert.equal(await date.getAttribute("data-fj-section"), "获奖情况");
    assert.equal(await date.getAttribute("data-fj-required"), "");
    assert.equal(await page.locator("[data-fj-unsupported]").count(), 1);
    assert.equal(
      (await operateWidget(page, date, "2025")).reasonCode,
      "date_precision",
    );
    assert.equal(
      (await operateWidget(page, date, "2025-06")).current,
      "2025-06",
    );
    assert.equal((await readWidgetValue(date)).current, "2025-06");
  } finally {
    await browser.close();
  }
});

test("Moka commits trusted menu clicks and replaces only a month defaulted by the year change", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <main class="apply-blocks-x">
        <div class="blockTitle-x"><span class="text-x">教育背景</span></div>
        <div class="apply-fields-x"><div class="apply-field-x">
          <span class="title-x">就读时间</span>
          <div class="ctrl-x">
            ${["年", "月", "年", "月"]
              .map(
                (part) =>
                  `<label class="sd-Select-container-x">
                <span class="sd-Input-display-value-x"></span><input placeholder="${part}">
              </label>`,
              )
              .join("")}
          </div>
        </div></div>
      </main>
      <script>
        for (const [index, picker] of [...document.querySelectorAll('label')].entries()) {
          picker.onclick = event => {
            if (event.target.tagName !== 'INPUT') return;
            document.querySelector('.sd-Dropdown-dropdown-x')?.remove();
            const popup = document.createElement('div');
            popup.className = 'sd-Dropdown-dropdown-x';
            const option = document.createElement('div');
            option.className = 'sd-Menu-content-item-x';
            option.textContent = index % 2 ? '9月' : '2023年';
            option.onclick = event => {
              if (!event.isTrusted) return;
              picker.firstElementChild.textContent = option.textContent;
              if (!(index % 2)) picker.nextElementSibling.firstElementChild.textContent = '1月';
              popup.remove();
            };
            popup.append(option);
            document.body.append(popup);
          };
        }
      </script>`);
    await page.evaluate(platformFormInPage);
    const start = page.locator('[data-fj-moka-date="0"]');
    const end = page.locator('[data-fj-moka-date="1"]');
    assert.equal(
      (await operateWidget(page, start, "2023-09")).current,
      "2023-09",
    );
    assert.equal((await readWidgetValue(start)).current, "2023-09");
    assert.equal((await readWidgetValue(end)).current, "");
    assert.equal(
      (await operateWidget(page, start, "2023-01")).current,
      "2023-09",
    );
  } finally {
    await browser.close();
  }
});

test("Moka verifies the site attachment name and skips an already uploaded file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "wangshen-moka-upload-"));
  const browser = await chromium.launch();
  try {
    const file = join(directory, "resume.pdf");
    await writeFile(file, "example");
    const page = await browser.newPage();
    await page.setContent(`
      <main data-nav-id="block-uploadInfo">
        <div class="apply-field-x"><span class="title-x">附件简历</span><input type="file" hidden>
          <div id="result"></div>
        </div>
      </main>
      <script>
        window.uploads = 0;
        document.querySelector('input').onchange = (event) => {
          window.uploads++;
          const name = event.target.files[0].name;
          const result = document.querySelector('#result');
          result.innerHTML = '<span role="progressbar">上传中</span>';
          setTimeout(() => {
            result.innerHTML = '<span class="fileName-x"></span>';
            result.firstChild.textContent = name;
          }, 300);
        };
      </script>`);
    await page.evaluate(platformFormInPage);
    const input = page.locator("[data-fj-moka-upload]");
    assert.deepEqual(await readMokaFileNames(input), []);
    assert.equal(await checkMokaUpload(input, [file], true), null);
    assert.deepEqual(await readMokaFileNames(input), ["resume.pdf"]);
    assert.equal(await checkMokaUpload(input, [file], true), null);
    assert.equal(await page.evaluate(() => window.uploads), 1);
  } finally {
    await browser.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Moka exposes the privacy agreement and binds an ongoing date to its end field", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <form>
        <div class="apply-blocks-x">
          <div class="apply-field-x"><span class="title-x">起止时间</span>
            <div class="ctrl-x">
              <div class="sd-Select-container-x"></div><div class="sd-Select-container-x"></div>
              <div class="sd-Select-container-x"></div><div class="sd-Select-container-x"></div>
              <label class="sd-Checkbox-container-x"><input type="checkbox">至今</label>
            </div>
          </div>
        </div>
        <span class="sd-Spacing-spacing-inline-x"><input id="privacy" type="checkbox"><span>我已阅读并同意《隐私协议》</span></span>
        <label><input id="newsletter" type="checkbox">我已阅读招聘动态</label>
      </form>`);
    await page.evaluate(platformFormInPage);
    const end = page.locator('[data-fj-moka-date="1"]');
    assert.equal(await end.getAttribute("data-fj-platform-label"), "结束时间");
    assert.equal((await operateWidget(page, end, "至今")).current, "至今");
    assert.equal((await readWidgetValue(end)).current, "至今");
    assert.equal(
      await page.locator("#privacy").getAttribute("data-fj-required"),
      "",
    );
    assert.equal(await page.locator("#privacy").isChecked(), false);
    assert.equal(
      await page.locator("#newsletter").getAttribute("data-fj-moka"),
      null,
    );
  } finally {
    await browser.close();
  }
});

test("Moka retries only files without confirmed rows and reads uploaded portrait evidence", async () => {
  const directory = await mkdtemp(join(tmpdir(), "wangshen-moka-retry-"));
  const browser = await chromium.launch();
  try {
    const paths = ["first.pdf", "second.pdf"].map((name) =>
      join(directory, name),
    );
    await Promise.all(paths.map((path) => writeFile(path, "example")));
    const page = await browser.newPage();
    await page.route("https://images.example.test/**", (route) =>
      route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"/>',
      }),
    );
    await page.setContent(`
      <div class="apply-field-x"><input id="attach" type="file" multiple><div id="rows"></div></div>
      <div class="apply-field-x"><input id="portrait" type="file">
        <img class="portrait-upload-avatar uploaded" src="https://images.example.test/signed-avatar">
      </div>
      <div class="apply-field-x"><input id="resumeKey" type="file">
        <button class="file_upload-btn">confirmed.pdf</button>
      </div>
      <script>
        window.attempts = [];
        document.querySelector('#attach').onchange = (event) => {
          const names = [...event.target.files].map((file) => file.name);
          window.attempts.push(names);
          for (const name of names) {
            document.getElementById(name)?.remove();
            const row = document.createElement('div');
            row.id = name;
            row.className = 'sd-FileList-attachmentFileWrap-x';
            const file = document.createElement('span');
            file.className = 'sd-FileList-attachmentFileName-x';
            file.textContent = name;
            row.append(file);
            if (name === 'second.pdf' && window.attempts.length === 1) {
              const error = document.createElement('span');
              error.className = 'sd-FileList-attachmentFileDescError-x';
              error.textContent = '上传失败';
              row.append(error);
            }
            document.querySelector('#rows').append(row);
          }
        }
      </script>`);
    const input = page.locator("#attach");
    assert.equal(
      (await checkMokaUpload(input, paths, true))?.reasonCode,
      "attachment_error",
    );
    assert.equal(await checkMokaUpload(input, paths, true), null);
    assert.deepEqual(await page.evaluate(() => window.attempts), [
      ["first.pdf", "second.pdf"],
      ["second.pdf"],
    ]);
    assert.deepEqual(await readMokaFileNames(input), [
      "first.pdf",
      "second.pdf",
    ]);
    assert.deepEqual(await readMokaFileNames(page.locator("#portrait")), [
      "已上传照片",
    ]);
    assert.deepEqual(await readMokaFileNames(page.locator("#resumeKey")), [
      "confirmed.pdf",
    ]);
  } finally {
    await browser.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Moka selects an exact asynchronous result from the linked portal", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div class="apply-blocks-x"><div class="apply-field-x">
        <span class="title-x">学校名称</span><div class="ctrl-x">
          <div class="sd-Select-container-x"><input role="combobox" aria-controls="results"></div>
        </div>
      </div></div>
      <div id="results" class="sd-Dropdown-dropdown-x"></div>
      <div class="sd-Dropdown-dropdown-x"><div class="sd-Menu-content-item-x">示例大学</div></div>
      <script>
        const input = document.querySelector('input');
        input.oninput = () => {
          if (input.value !== '示例大学') return;
          setTimeout(() => {
            const option = document.createElement('div');
            option.className = 'sd-Menu-content-item-x';
            option.textContent = '示例大学';
            option.onclick = () => {
              const selected = document.createElement('span');
              selected.setAttribute('aria-selected', 'true');
              selected.textContent = option.textContent;
              input.parentElement.append(selected);
              option.remove();
            };
            document.querySelector('#results').append(option);
          }, 200);
        };
      </script>`);
    await page.evaluate(platformFormInPage);
    const picker = page.locator('[data-fj-platform-label="学校名称"]');
    assert.equal((await operateWidget(page, picker)).optionsStatus, "partial");
    assert.equal(
      (await operateWidget(page, picker, "示例大学")).current,
      "示例大学",
    );
  } finally {
    await browser.close();
  }
});

test("Moka preflights owned multi-select options and preserves committed selections", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div class="apply-blocks-x"><div class="apply-field-x">
        <span class="title-x">意向城市</span><div class="ctrl-x">
          <div class="sd-Select-container-x"><input role="combobox" aria-controls="cities" readonly>
            <span class="singleValue-x">广州</span>
          </div>
        </div>
      </div></div>
      <div id="cities" role="listbox">
        <div class="sd-Menu-content-item-x" role="option" aria-selected="true"><i class="sd-Select-checkbox-x"></i>广州</div>
        <div class="sd-Menu-content-item-x" role="option"><i class="sd-Select-checkbox-x"></i>深圳</div>
        <div class="sd-Menu-content-item-x" role="option"><i class="sd-Select-checkbox-x"></i>杭州</div>
      </div>
      <div role="listbox"><div class="sd-Menu-content-item-x"><i class="sd-Select-checkbox-x"></i>苏州</div></div>
      <script>
        window.changes = [];
        document.querySelectorAll('#cities [role=option]').forEach(option => {
          option.onclick = () => {
            window.changes.push(option.textContent);
            const selected = document.createElement('span');
            selected.className = 'singleValue-x';
            selected.textContent = option.textContent;
            document.querySelector('.sd-Select-container-x').append(selected);
            option.setAttribute('aria-selected', 'true');
          };
        });
      </script>`);
    await page.evaluate(platformFormInPage);
    const picker = page.locator('[data-fj-platform-label="意向城市"]');
    assert.equal(
      (await operateWidget(page, picker, "深圳，苏州")).reasonCode,
      "option_incompatible",
    );
    assert.deepEqual(await page.evaluate(() => window.changes), []);
    assert.equal(
      (await operateWidget(page, picker, "广州，深圳，杭州")).current,
      "广州, 深圳, 杭州",
    );
    assert.deepEqual(await page.evaluate(() => window.changes), [
      "深圳",
      "杭州",
    ]);
    assert.equal((await readWidgetValue(picker)).current, "广州, 深圳, 杭州");
  } finally {
    await browser.close();
  }
});
