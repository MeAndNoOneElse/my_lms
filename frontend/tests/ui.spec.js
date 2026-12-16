import { test, expect } from '@playwright/test';

test.describe('Semester League UI', () => {
  test('страница входа загружается', async ({ page }) => {
    await page.goto('/login');
    await expect(page).toHaveURL('/login');
    await expect(page.locator('h2')).toContainText('Вход в Semester League');
    await expect(page.locator('input[type="text"]')).toBeVisible();
    await expect(page.locator('input[type="password"]')).toBeVisible();
    await expect(page.locator('button[type="submit"]')).toBeVisible();
  });

  test('страница регистрации загружается', async ({ page }) => {
    await page.goto('/register');
    await expect(page).toHaveURL('/register');
    await expect(page.locator('h2')).toContainText('Регистрация');
  });

  test('главная страница перенаправляет на вход без аутентификации', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL('/login');
  });

  test('страница рейтинга перенаправляет на вход без аутентификации', async ({ page }) => {
    await page.goto('/rating');
    await expect(page).toHaveURL('/login');
  });

  test('страница магазина перенаправляет на вход без аутентификации', async ({ page }) => {
    await page.goto('/shop');
    await expect(page).toHaveURL('/login');
  });

  test('страница обмена перенаправляет на вход без аутентификации', async ({ page }) => {
    await page.goto('/exchange');
    await expect(page).toHaveURL('/login');
  });

  test('страница переноса дедлайна перенаправляет на вход без аутентификации', async ({ page }) => {
    await page.goto('/deadline');
    await expect(page).toHaveURL('/login');
  });

  test('страница профиля перенаправляет на вход без аутентификации', async ({ page }) => {
    await page.goto('/profile');
    await expect(page).toHaveURL('/login');
  });

  test('страница достижений перенаправляет на вход без аутентификации', async ({ page }) => {
    await page.goto('/achievements');
    await expect(page).toHaveURL('/login');
  });

  test('страница логов перенаправляет на вход без аутентификации', async ({ page }) => {
    await page.goto('/logs');
    await expect(page).toHaveURL('/login');
  });

  test('успешный вход тестовым пользователем', async ({ page }) => {
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');
    await expect(page.locator('text=Semester League')).toBeVisible();
  });

  test('после входа доступна главная страница задач', async ({ page }) => {
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await expect(page).toHaveURL('/');
    await expect(page.locator('text=Доступные задачи')).toBeVisible();
  });

  test('после входа доступна страница рейтинга', async ({ page }) => {
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await page.goto('/rating');
    await expect(page).toHaveURL('/rating');
    await expect(page.locator('h1')).toContainText('Рейтинг');
  });

  test('после входа доступна страница магазина', async ({ page }) => {
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await page.click('a[href="/shop"]');
    await expect(page).toHaveURL('/shop');
    await expect(page.locator('h1')).toContainText('Магазин');
  });

  test('после входа доступна страница обмена рейтинга', async ({ page }) => {
    page.on('console', msg => console.log('PAGE LOG:', msg.text()));
    page.on('pageerror', err => console.log('PAGE ERROR:', err.message));
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await page.click('a[href="/exchange"]');
    await expect(page).toHaveURL('/exchange');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('body')).not.toBeEmpty();
  });

  test('после входа доступна страница переноса дедлайна', async ({ page }) => {
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await page.click('a[href="/deadline"]');
    await expect(page).toHaveURL('/deadline');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('body')).not.toBeEmpty();
  });

  test('после входа доступна страница профиля', async ({ page }) => {
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await page.waitForURL('/');
    await page.goto('/profile/1');
    await expect(page).toHaveURL('/profile/1');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(2000);
    await expect(page.locator('body')).not.toBeEmpty();
  });

  test('после входа доступна страница достижений', async ({ page }) => {
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await page.goto('/achievements');
    await expect(page).toHaveURL('/achievements');
    await expect(page.locator('h1')).toContainText('Достижения');
  });

  test('после входа доступна страница логов LLM', async ({ page }) => {
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await page.click('a[href="/logs"]');
    await expect(page).toHaveURL('/logs');
    await expect(page.locator('h1')).toContainText('Логи проверок LLM');
  });

  test('создание новой задачи', async ({ page }) => {
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await page.click('a[href="/tasks/create"]');
    await expect(page).toHaveURL('/tasks/create');
    await expect(page.locator('h1')).toContainText('Создать задачу');
    await expect(page.locator('input[placeholder*="Название задачи"]')).toBeVisible();
  });

  test('выход из системы', async ({ page }) => {
    await page.goto('/login');
    await page.fill('input[type="text"]', 'testuser');
    await page.fill('input[type="password"]', 'testpass123');
    await page.click('button[type="submit"]');
    await page.click('button:has-text("Выйти")');
    await expect(page).toHaveURL('/login');
  });
});
