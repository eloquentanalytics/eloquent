import { chromium } from 'playwright';
import fs from 'fs';

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  
  try {
    // Ensure docs/img exists
    if (!fs.existsSync('docs/img')) {
      fs.mkdirSync('docs/img', { recursive: true });
    }

    const page = await context.newPage();
    console.log("Capturing Landing Page...");
    // 1. Landing page (unauthenticated)
    await page.goto('http://localhost:3000/');
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: 'docs/img/homepage.png', fullPage: true });

    console.log("Logging in...");
    // 2. Login
    await page.goto('http://localhost:3000/dev-login');
    // usually dashboard has #poll-form
    await page.waitForSelector('#poll-form', { timeout: 10000 });
    
    console.log("Capturing Dashboard...");
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: 'docs/img/dashboard.png', fullPage: true });

    console.log("Capturing Pricing...");
    // 3. Pricing
    await page.goto('http://localhost:3000/pricing');
    await page.waitForSelector('#checkout-btn');
    await page.screenshot({ path: 'docs/img/pricing.png', fullPage: true });

    console.log("Capturing Results...");
    // 4. Results
    // First, try to find an existing result from the dashboard history
    await page.goto('http://localhost:3000/');
    await page.waitForLoadState('networkidle');
    
    const firstResultLink = await page.$('.history-item, a[href^="/result/"]');
    if (firstResultLink) {
      const url = await firstResultLink.getAttribute('href');
      await page.goto(`http://localhost:3000${url}`);
    } else {
      // Create a fast poll if none exists
      console.log("No results found. Creating a poll...");
      await page.goto('http://localhost:3000/');
      await page.evaluate(() => {
        document.getElementById('prompt').value = 'Is the redesign looking really awesome?';
        const inputs = document.querySelectorAll('.option-input');
        if (inputs.length >= 2) {
          inputs[0].value = 'Yes';
          inputs[1].value = 'Absolutely';
        }
        document.getElementById('submit-btn').disabled = false;
      });
      // trigger input event so React/Vanilla listeners catch it if needed
      await page.evaluate(() => {
        document.getElementById('prompt').dispatchEvent(new Event('input', { bubbles: true }));
      });
      
      await page.waitForTimeout(500); 
      // Click submit
      await page.click('#submit-btn');
      
      // wait for result to appear inline
      await page.waitForSelector('#poll-result a[href^="/result/"]', { timeout: 60000 });
      const url = await page.$eval('#poll-result a[href^="/result/"]', el => el.getAttribute('href'));
      await page.goto(`http://localhost:3000${url}`);
    }

    await page.waitForLoadState('networkidle');
    // Wait for the layout to un-hide
    await page.waitForFunction(() => {
      const el = document.getElementById('result-layout');
      return el && window.getComputedStyle(el).display !== 'none';
    }, { timeout: 15000 }).catch(() => console.log('Timeout waiting for result-layout. Capturing anyway.'));
    
    await page.screenshot({ path: 'docs/img/results.png', fullPage: true });
    
    console.log("Screenshots updated successfully.");
  } catch (err) {
    console.error("Error capturing screenshots:", err);
  } finally {
    await browser.close();
  }
})();
