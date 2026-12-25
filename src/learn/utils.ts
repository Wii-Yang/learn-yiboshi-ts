import { By, error, type WebDriver, type WebElement } from 'selenium-webdriver';
import { closeDialogs } from './dialog-manager.ts';

/**
 * 获取跳转后网址
 * @param button
 */
export async function getRedirectURLByButton(button: WebElement): Promise<string> {
  const browser: WebDriver = button.getDriver();
  const clickTargets: WebElement[] = await button.findElements(By.css('a,button,input'));
  const clickTarget: WebElement = clickTargets[0] || button;
  const clickText: string = (await clickTarget.getText()) || (await clickTarget.getAttribute('value')) || '';

  // 当前窗口
  const currentWindowHandle: string = await browser.getWindowHandle();
  // 跳转前所有窗口
  const beforeAllWindowHandles: string[] = await browser.getAllWindowHandles();
  const beforeURL: string = await browser.getCurrentUrl();

  // 跳转
  await closeDialog(browser);
  await installPopupURLCapture(browser);
  await browser.executeScript('arguments[0].scrollIntoView(false);', clickTarget);
  console.log(`点击跳转入口：${clickText || '未知按钮'}`);
  await safeClick(browser, clickTarget);

  try {
    let lastDialogSweepTime = 0;
    await browser.wait(async (): Promise<boolean> => {
      const newHandles = await browser.getAllWindowHandles();
      if (newHandles.length > beforeAllWindowHandles.length) {
        return true;
      }

      const currentURL: string = await browser.getCurrentUrl();
      const capturedPopupURL = await getCapturedPopupURL(browser);
      if (currentURL !== beforeURL || !!capturedPopupURL) {
        return true;
      }

      // 入口点击后才弹出的弹窗（如“继续上次观看课程”）会拦截跳转，等待期间周期性关闭
      const now = Date.now();
      if (now - lastDialogSweepTime > 2000) {
        lastDialogSweepTime = now;
        await sweepBlockingDialogs(browser);
      }
      return false;
    }, 1000 * 20);
  } catch (error) {
    await restorePopupURLCapture(browser);
    await logRedirectDebug(browser, clickTarget, beforeAllWindowHandles.length);
    throw error;
  }

  // 跳转后所有窗口
  const afterAllWindowHandles: string[] = await browser.getAllWindowHandles();
  const capturedPopupURL = await getCapturedPopupURL(browser);
  await restorePopupURLCapture(browser);

  if (afterAllWindowHandles.length === beforeAllWindowHandles.length) {
    if (capturedPopupURL) {
      console.log(`已捕获被浏览器拦截的跳转地址：${new URL(capturedPopupURL, beforeURL).pathname}`);
      return new URL(capturedPopupURL, beforeURL).href;
    }

    const redirectURL: string = await browser.getCurrentUrl();
    await browser.navigate().back();
    await browser.wait(async () => (await browser.getCurrentUrl()) === beforeURL, 1000 * 10);
    return redirectURL;
  }

  // 跳转窗口
  const redirectWindowHandle: string = afterAllWindowHandles.find(
    (item: string) => !beforeAllWindowHandles.includes(item),
  )!;

  // 切换到跳转后到页面
  await browser.switchTo().window(redirectWindowHandle);

  // 获取到跳转后网址
  await browser.wait(async () => {
    const redirectURL: string = await browser.getCurrentUrl();
    return redirectURL && redirectURL !== 'about:blank';
  }, 1000 * 10);
  const redirectURL: string = await browser.getCurrentUrl();

  // 浏览器关闭跳转后窗口
  await browser.close();
  // 浏览器切换到跳转前窗口
  await browser.switchTo().window(currentWindowHandle);

  return redirectURL;
}

async function sweepBlockingDialogs(browser: WebDriver): Promise<void> {
  try {
    await closeDialog(browser);
  } catch {
    // 等待跳转期间出现的未知弹窗交由后续流程处理，不中断跳转等待
  }
}

async function installPopupURLCapture(browser: WebDriver): Promise<void> {
  await browser.executeScript(`
    if (!window.__yiboshiOriginalOpen) {
      window.__yiboshiOriginalOpen = window.open;
    }
    window.__yiboshiCapturedPopupURL = '';
    window.open = function(url, ...args) {
      window.__yiboshiCapturedPopupURL = typeof url === 'string' ? url : String(url || '');
      return window.__yiboshiOriginalOpen.call(window, url, ...args);
    };
  `);
}

async function getCapturedPopupURL(browser: WebDriver): Promise<string> {
  return await browser.executeScript(`return window.__yiboshiCapturedPopupURL || '';`);
}

async function restorePopupURLCapture(browser: WebDriver): Promise<void> {
  await browser.executeScript(`
    if (window.__yiboshiOriginalOpen) {
      window.open = window.__yiboshiOriginalOpen;
      delete window.__yiboshiOriginalOpen;
    }
    delete window.__yiboshiCapturedPopupURL;
  `);
}

async function logRedirectDebug(browser: WebDriver, clickTarget: WebElement, beforeWindowCount: number): Promise<void> {
  const currentURL: string = await browser.getCurrentUrl();
  const windowHandles: string[] = await browser.getAllWindowHandles();
  console.error(`跳转失败：窗口数量 ${beforeWindowCount} -> ${windowHandles.length}，当前地址：${currentURL}`);

  try {
    console.error('跳转目标元素：', {
      text: await clickTarget.getText(),
      href: await clickTarget.getAttribute('href'),
      className: await clickTarget.getAttribute('class'),
      disabled: await clickTarget.getAttribute('disabled'),
      displayed: await clickTarget.isDisplayed(),
      enabled: await clickTarget.isEnabled(),
    });
  } catch (targetError) {
    console.error('读取跳转目标元素信息失败', targetError);
  }

  const messageBoxes: WebElement[] = await browser.findElements(By.className('el-message-box__wrapper'));
  for (let i = 0; i < messageBoxes.length; i++) {
    const display: string = await messageBoxes[i]!.getCssValue('display');
    if (display !== 'none') {
      console.error(`可见消息框：${await messageBoxes[i]!.getText()}`);
    }
  }

  const dialogs: WebElement[] = await browser.findElements(By.className('el-dialog__wrapper'));
  for (let i = 0; i < dialogs.length; i++) {
    const display: string = await dialogs[i]!.getCssValue('display');
    if (display !== 'none') {
      console.error(`可见对话框：${await dialogs[i]!.getText()}`);
    }
  }
}

/**
 * 关闭对话框
 * @param browser
 */
export async function closeDialog(browser: WebDriver): Promise<void> {
  await closeDialogs(browser);
}

async function safeClick(browser: WebDriver, element: WebElement): Promise<void> {
  await closeDialog(browser);
  try {
    await browser.executeScript('arguments[0].scrollIntoView({ block: "center", inline: "center" });', element);
    await element.click();
  } catch (clickError) {
    if (isClickFallbackError(clickError)) {
      await closeDialog(browser);
      await browser.actions({ async: true }).move({ origin: element }).click().perform();
      return;
    }
    throw clickError;
  }
}

function isClickFallbackError(clickError: unknown): boolean {
  return (
    clickError instanceof error.ElementNotInteractableError ||
    clickError instanceof error.ElementClickInterceptedError ||
    (clickError instanceof Error &&
      (clickError.name === 'ElementNotInteractableError' || clickError.name === 'ElementClickInterceptedError'))
  );
}
