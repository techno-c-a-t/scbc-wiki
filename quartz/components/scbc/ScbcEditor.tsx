import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "../types"
// @ts-ignore
import script from "./scbcEditor.inline"
import style from "./scbcEditor.scss"
import { classNames } from "../../util/lang"

const ScbcEditor: QuartzComponent = ({ displayClass }: QuartzComponentProps) => {
  return (
    <div class={classNames(displayClass, "scbc-editor-root")} data-scbc-editor-root>
      {/* Contextual Action Bar (hidden for anonymous users & viewers on public pages) */}
      <div class="scbc-editor-bar" data-scbc-bar hidden>
        <span class="scbc-group-badge" data-scbc-group-badge hidden>
          <svg
            class="scbc-pixel-icon"
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="currentColor"
            aria-hidden="true"
            shape-rendering="crispEdges"
          >
            <path d="M5 2h6v2h1v3h1v7H3V7h1V4h1V2zm2 2v3h2V4H7zm0 5v3h2V9H7z" />
          </svg>
          <span data-scbc-group-label>Команда SCBC</span>
        </span>

        <div class="scbc-editor-actions" data-scbc-actions hidden>
          <button
            type="button"
            class="scbc-btn scbc-btn--edit"
            data-scbc-edit
            hidden
          >
            <svg
              class="scbc-pixel-icon"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
              shape-rendering="crispEdges"
            >
              <path d="M11 1h2v2h2v2h-2v2h-2v2H9v2H7v2H5v1H2v-3h1V9h2V7h2V5h2V3h2V1zm-7 9v2h2v-1h1v-1H6V9H5v1H4z" />
            </svg>
            <span>Редактировать</span>
          </button>

          <button
            type="button"
            class="scbc-btn scbc-btn--new"
            data-scbc-new
            hidden
          >
            <svg
              class="scbc-pixel-icon"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
              shape-rendering="crispEdges"
            >
              <path d="M7 2h2v5h5v2H9v5H7V9H2V7h5V2z" />
            </svg>
            <span>Новая статья</span>
          </button>

          <button
            type="button"
            class="scbc-btn scbc-btn--section"
            data-scbc-new-section
            hidden
          >
            <svg
              class="scbc-pixel-icon"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
              shape-rendering="crispEdges"
            >
              <path d="M1 3h6l1 2h7v8H1V3zm2 2v6h10V7H7L6 5H3z" />
            </svg>
            <span>Новый раздел</span>
          </button>

          <button
            type="button"
            class="scbc-btn scbc-btn--move"
            data-scbc-move
            hidden
          >
            <svg
              class="scbc-pixel-icon"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
              shape-rendering="crispEdges"
            >
              <path d="M2 7h8V4l4 4-4 4V9H2V7z" />
            </svg>
            <span>Переместить</span>
          </button>

          <button
            type="button"
            class="scbc-btn scbc-btn--danger-outline"
            data-scbc-delete
            hidden
          >
            <svg
              class="scbc-pixel-icon"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
              shape-rendering="crispEdges"
            >
              <path d="M5 2h6v1h3v2H2V3h3V2zm-1 4h8v8H4V6zm2 2v4h1V8H6zm3 0v4h1V8H9z" />
            </svg>
            <span>Удалить</span>
          </button>
        </div>
      </div>

      {/* Native <dialog> Modal Markdown Editor (no role="dialog" or aria-modal) */}
      <dialog
        class="scbc-editor-dialog"
        data-scbc-dialog
        aria-labelledby="scbc-editor-modal-title"
      >
        <div class="scbc-editor-shell">
          {/* Header (div instead of <header> to avoid Quartz global header { margin: 2rem 0 }) */}
          <div class="scbc-editor-header">
            <div class="scbc-editor-header-left">
              <span class="scbc-mode-pill" data-scbc-mode-pill>
                Редактирование
              </span>
              <h1 id="scbc-editor-modal-title" class="scbc-editor-heading" data-scbc-modal-title>
                Редактор статьи
              </h1>
              <span
                class="scbc-dirty-badge"
                data-scbc-dirty
                aria-label="Есть несохранённые изменения"
              >
                Изменено
              </span>
            </div>

            <div class="scbc-editor-header-right">
              <div
                class="scbc-view-switch"
                role="group"
                aria-label="Режим отображения редактора"
                data-scbc-view-switch
              >
                <button
                  type="button"
                  class="scbc-view-btn"
                  data-view-mode="edit"
                  aria-pressed="false"
                >
                  Редактор
                </button>
                <button
                  type="button"
                  class="scbc-view-btn scbc-view-btn--split"
                  data-view-mode="split"
                  aria-pressed="true"
                >
                  Сплит
                </button>
                <button
                  type="button"
                  class="scbc-view-btn"
                  data-view-mode="preview"
                  aria-pressed="false"
                >
                  Превью
                </button>
              </div>

              <button
                type="button"
                class="scbc-icon-btn scbc-close-btn"
                data-scbc-close
                aria-label="Закрыть редактор"
                title="Закрыть (Esc)"
              >
                <svg
                  class="scbc-pixel-icon"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                  aria-hidden="true"
                  shape-rendering="crispEdges"
                >
                  <path d="M3 3h2v2h2v2h2V5h2V3h2v2h-2v2H9v2h2v2h2v2h-2v-2H9V9H7v2H5v2H3v-2h2V9h2V7H5V5H3V3z" />
                </svg>
              </button>
            </div>
          </div>

          {/* Frontmatter Collapsible Trigger (compact strip on both desktop & mobile) */}
          <button
            type="button"
            class="scbc-fm-mobile-toggle"
            data-scbc-fm-toggle
            aria-expanded="true"
            aria-controls="scbc-fm-panel"
          >
            <span class="scbc-fm-toggle-label">Метаданные статьи</span>
            <span class="scbc-fm-toggle-summary" data-scbc-fm-summary></span>
            <svg
              class="scbc-fm-chevron"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
              shape-rendering="crispEdges"
            >
              <path d="M3 5h2v2h2v2h2V7h2V5h2v2h-2v2H9v2H7V9H5V7H3V5z" />
            </svg>
          </button>

          {/* Structured Frontmatter Bar */}
          <section
            id="scbc-fm-panel"
            class="scbc-frontmatter-bar"
            aria-label="Параметры статьи"
            data-scbc-fm-panel
          >
            <label class="scbc-field scbc-field--title">
              <span class="scbc-field-label">Заголовок</span>
              <input
                type="text"
                id="scbc-ed-title"
                class="scbc-input"
                data-scbc-title
                placeholder="Название статьи"
                autocomplete="off"
                required
              />
            </label>

            <label class="scbc-field scbc-field--slug">
              <span class="scbc-field-label">
                Путь / Slug
                <span class="scbc-field-hint" data-scbc-slug-hint>
                  ASCII: members/new-player
                </span>
              </span>
              <input
                type="text"
                id="scbc-ed-slug"
                class="scbc-input scbc-input--mono"
                data-scbc-slug
                placeholder="members/new-player"
                autocomplete="off"
                spellcheck={false}
                required
              />
            </label>

            <label class="scbc-field scbc-field--group">
              <span class="scbc-field-label">Группа доступа</span>
              <select id="scbc-ed-group" class="scbc-select" data-scbc-group></select>
            </label>

            <label class="scbc-field scbc-field--parent" data-scbc-parent-field hidden>
              <span class="scbc-field-label">Раздел / папка</span>
              <select id="scbc-ed-parent" class="scbc-select" data-scbc-parent></select>
            </label>

            <label class="scbc-field scbc-field--tags">
              <span class="scbc-field-label">Теги</span>
              <input
                type="text"
                id="scbc-ed-tags"
                class="scbc-input scbc-input--mono"
                data-scbc-tags
                placeholder="member, ability"
                autocomplete="off"
              />
            </label>
          </section>

          {/* Inline Error Banner */}
          <div class="scbc-editor-alert" role="alert" data-scbc-alert hidden>
            <svg
              class="scbc-pixel-icon scbc-alert-icon"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
              shape-rendering="crispEdges"
            >
              <path d="M7 1h2v2h2v2H9v6H7V5H5V3h2V1zm0 12h2v2H7v-2z" />
            </svg>
            <span class="scbc-alert-text" data-scbc-alert-text></span>
            <button
              type="button"
              class="scbc-alert-dismiss"
              data-scbc-alert-dismiss
              aria-label="Скрыть ошибку"
            >
              ×
            </button>
          </div>

          {/* Markdown Authoring Toolbar + Anchored Pickers */}
          <div class="scbc-toolbar-wrap" data-scbc-toolbar-wrap>
            <div
              class="scbc-toolbar"
              role="toolbar"
              aria-label="Форматирование Markdown"
              aria-controls="scbc-ed-textarea"
              data-scbc-toolbar
              {...({ focusgroup: "toolbar wrap" } as Record<string, string>)}
            >
              <div class="scbc-tb-group" role="group" aria-label="Заголовки и стиль">
                <button
                  type="button"
                  class="scbc-tb-btn scbc-tb-btn--mono"
                  data-cmd="h2"
                  title="Заголовок 2 уровня"
                >
                  H2
                </button>
                <button
                  type="button"
                  class="scbc-tb-btn scbc-tb-btn--mono"
                  data-cmd="h3"
                  title="Заголовок 3 уровня"
                >
                  H3
                </button>
                <button
                  type="button"
                  class="scbc-tb-btn scbc-tb-btn--bold"
                  data-cmd="bold"
                  title="Жирный (Ctrl+B)"
                  aria-label="Жирный"
                >
                  B
                </button>
                <button
                  type="button"
                  class="scbc-tb-btn scbc-tb-btn--italic"
                  data-cmd="italic"
                  title="Курсив (Ctrl+I)"
                  aria-label="Курсив"
                >
                  I
                </button>
                <button
                  type="button"
                  class="scbc-tb-btn scbc-tb-btn--mono"
                  data-cmd="code"
                  title="Код"
                >
                  {"`code`"}
                </button>
              </div>

              <span class="scbc-tb-sep" role="separator" aria-orientation="vertical"></span>

              <div class="scbc-tb-group" role="group" aria-label="Структура">
                <button
                  type="button"
                  class="scbc-tb-btn"
                  data-cmd="list"
                  title="Маркированный список"
                >
                  Список
                </button>
                <button
                  type="button"
                  class="scbc-tb-btn"
                  data-cmd="table"
                  title="Вставить таблицу (2 колонки)"
                >
                  Таблица
                </button>
              </div>

              <span class="scbc-tb-sep" role="separator" aria-orientation="vertical"></span>

              <div class="scbc-tb-group" role="group" aria-label="Вики-ссылки и блоки">
                <button
                  type="button"
                  class="scbc-tb-btn scbc-tb-btn--accent"
                  data-cmd="wikilink"
                  aria-haspopup="listbox"
                  aria-expanded="false"
                  title="Вставить вики-ссылку [[slug|Заголовок]]"
                >
                  {"[[Ссылка]]"}
                </button>
                <button
                  type="button"
                  class="scbc-tb-btn scbc-tb-btn--accent"
                  data-cmd="callout-menu"
                  aria-haspopup="menu"
                  aria-expanded="false"
                  title="Вставить блок Callout"
                >
                  Callout ▾
                </button>
                <button
                  type="button"
                  class="scbc-tb-btn scbc-tb-btn--accent"
                  data-cmd="image"
                  data-scbc-image-btn
                  title="Загрузить фото (до 16 МБ → JPG 1920×1080; также Ctrl+V или перетаскивание)"
                >
                  <svg
                    class="scbc-pixel-icon"
                    width="13"
                    height="13"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                    aria-hidden="true"
                    shape-rendering="crispEdges"
                    style="margin-inline-end: 0.3rem;"
                  >
                    <path d="M1 2h14v12H1V2zm2 2v8h10V4H3zm2 2h2v2H5V6zm4 2l3 3H4l2-2 1 1 2-2z" />
                  </svg>
                  <span data-scbc-image-label>Фото</span>
                </button>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  data-scbc-image-input
                  hidden
                />
              </div>
            </div>

            {/* Searchable Wikilink Picker Popover */}
            <div
              class="scbc-picker scbc-wikilink-picker"
              data-scbc-wikilink-picker
              hidden
            >
              <div class="scbc-picker-head">
                <input
                  type="search"
                  class="scbc-input scbc-picker-search"
                  data-scbc-wikilink-search
                  placeholder="Поиск статьи по названию или slug..."
                  aria-label="Поиск статьи для вики-ссылки"
                  autocomplete="off"
                />
              </div>
              <ul
                class="scbc-picker-list"
                role="listbox"
                aria-label="Список статей"
                data-scbc-wikilink-list
              ></ul>
            </div>

            {/* Callout Dropdown Picker */}
            <div
              class="scbc-picker scbc-callout-picker"
              role="menu"
              aria-label="Выбор типа Callout"
              data-scbc-callout-picker
              hidden
            >
              <button type="button" class="scbc-callout-opt" role="menuitem" data-callout-type="ability">
                <span class="scbc-co-dot scbc-co-dot--ability"></span>
                <span class="scbc-co-code">[!ability]</span>
                <span class="scbc-co-name">Способность</span>
              </button>
              <button type="button" class="scbc-callout-opt" role="menuitem" data-callout-type="profile">
                <span class="scbc-co-dot scbc-co-dot--profile"></span>
                <span class="scbc-co-code">[!profile]</span>
                <span class="scbc-co-name">Профиль</span>
              </button>
              <button type="button" class="scbc-callout-opt" role="menuitem" data-callout-type="quote">
                <span class="scbc-co-dot scbc-co-dot--quote"></span>
                <span class="scbc-co-code">[!quote]</span>
                <span class="scbc-co-name">Цитата</span>
              </button>
              <button type="button" class="scbc-callout-opt" role="menuitem" data-callout-type="tip">
                <span class="scbc-co-dot scbc-co-dot--tip"></span>
                <span class="scbc-co-code">[!tip]</span>
                <span class="scbc-co-name">Совет</span>
              </button>
              <button type="button" class="scbc-callout-opt" role="menuitem" data-callout-type="warning">
                <span class="scbc-co-dot scbc-co-dot--warning"></span>
                <span class="scbc-co-code">[!warning]</span>
                <span class="scbc-co-name">Внимание</span>
              </button>
              <button type="button" class="scbc-callout-opt" role="menuitem" data-callout-type="info">
                <span class="scbc-co-dot scbc-co-dot--info"></span>
                <span class="scbc-co-code">[!info]</span>
                <span class="scbc-co-name">Справка</span>
              </button>
            </div>
          </div>

          {/* Split-Pane Editor & Live Quartz Preview */}
          <div class="scbc-editor-workspace" data-scbc-workspace data-view="split">
            <div class="scbc-pane scbc-pane-edit">
              <label class="scbc-sr-only" for="scbc-ed-textarea">
                Текст статьи в формате Markdown
              </label>
              <textarea
                id="scbc-ed-textarea"
                class="scbc-ed-textarea"
                data-scbc-textarea
                placeholder="Напишите текст статьи в формате Markdown..."
                spellcheck={true}
              ></textarea>
              <div class="scbc-pane-loading" data-scbc-loading hidden>
                <span class="scbc-spinner" aria-hidden="true"></span>
                <span>Загрузка исходника статьи...</span>
              </div>
            </div>

            <div class="scbc-pane scbc-pane-preview" aria-label="Предпросмотр статьи">
              <div class="scbc-preview-scroll">
                <article class="scbc-preview-article popover-hint" data-scbc-preview></article>
              </div>
            </div>
          </div>

          {/* Footer (div instead of <footer> to avoid Quartz global footer { margin-bottom: 4rem; opacity: 0.7 }) */}
          <div class="scbc-editor-footer">
            {/* Inline Unsaved Confirmation Bar (positioned without shifting footer buttons) */}
            <div
              class="scbc-discard-bar"
              data-scbc-discard-bar
              aria-hidden="true"
            >
              <span id="scbc-discard-msg" class="scbc-discard-msg">
                Есть несохранённые изменения. Закрыть без сохранения?
              </span>
              <div class="scbc-discard-actions">
                <button
                  type="button"
                  class="scbc-btn scbc-btn--danger"
                  data-scbc-discard-confirm
                  aria-describedby="scbc-discard-msg"
                >
                  Сбросить
                </button>
                <button
                  type="button"
                  class="scbc-btn scbc-btn--ghost"
                  data-scbc-discard-keep
                  aria-describedby="scbc-discard-msg"
                >
                  Продолжить правку
                </button>
              </div>
            </div>

            <div class="scbc-footer-meta">
              <input
                type="text"
                id="scbc-ed-commit"
                class="scbc-input scbc-commit-input"
                data-scbc-commit
                placeholder="Комментарий к правке (необязательно)"
                aria-label="Комментарий к правке (commit message)"
                autocomplete="off"
              />
              <span class="scbc-ed-stats" data-scbc-stats>
                0 слов · 0 симв.
              </span>
            </div>

            <div class="scbc-footer-actions">
              <button
                type="button"
                class="scbc-btn scbc-btn--ghost"
                data-scbc-cancel
              >
                Отмена
              </button>
              <button
                type="button"
                class="scbc-btn scbc-btn--primary"
                data-scbc-save
              >
                <span class="scbc-save-spinner" data-scbc-save-spinner hidden aria-hidden="true"></span>
                <span data-scbc-save-label>Сохранить</span>
              </button>
            </div>
          </div>

          <p class="scbc-sr-only" role="status" aria-live="polite" data-scbc-status></p>
        </div>
      </dialog>

      {/* Native <dialog> Delete Confirmation Modal */}
      <dialog
        class="scbc-delete-dialog"
        data-scbc-delete-dialog
        aria-labelledby="scbc-delete-modal-title"
      >
        <div class="scbc-delete-shell">
          <div class="scbc-delete-header">
            <h2 id="scbc-delete-modal-title" class="scbc-delete-heading">
              Удалить страницу?
            </h2>
            <button
              type="button"
              class="scbc-icon-btn"
              data-scbc-delete-close
              aria-label="Закрыть окно удаления"
            >
              ×
            </button>
          </div>
          <div class="scbc-delete-body">
            <p class="scbc-delete-desc" data-scbc-delete-desc>
              Страница будет удалена из Git-репозитория.
            </p>
            <div class="scbc-delete-target" data-scbc-delete-target></div>
            <label class="scbc-field">
              <span class="scbc-field-label">Причина удаления (commit message)</span>
              <input
                type="text"
                class="scbc-input"
                data-scbc-delete-reason
                placeholder="Например: устаревшая статья"
                autocomplete="off"
              />
            </label>
            <div class="scbc-editor-alert" role="alert" data-scbc-delete-error hidden>
              <span class="scbc-alert-text" data-scbc-delete-error-text></span>
            </div>
          </div>
          <div class="scbc-delete-footer">
            <button type="button" class="scbc-btn scbc-btn--ghost" data-scbc-delete-cancel>
              Отмена
            </button>
            <button type="button" class="scbc-btn scbc-btn--danger" data-scbc-delete-confirm>
              Удалить
            </button>
          </div>
        </div>
      </dialog>

      {/* Native <dialog> Move / Rename Article Modal */}
      <dialog
        class="scbc-move-dialog"
        data-scbc-move-dialog
        aria-labelledby="scbc-move-modal-title"
      >
        <div class="scbc-delete-shell">
          <div class="scbc-delete-header">
            <h2 id="scbc-move-modal-title" class="scbc-delete-heading">
              Переместить статью
            </h2>
            <button
              type="button"
              class="scbc-icon-btn"
              data-scbc-move-close
              aria-label="Закрыть окно перемещения"
            >
              ×
            </button>
          </div>
          <div class="scbc-delete-body">
            <div class="scbc-field">
              <span class="scbc-field-label">Текущий путь</span>
              <div class="scbc-delete-target" data-scbc-move-from></div>
            </div>

            <label class="scbc-field">
              <span class="scbc-field-label">Группа назначения</span>
              <select class="scbc-select" data-scbc-move-group></select>
            </label>

            <label class="scbc-field">
              <span class="scbc-field-label">Новый раздел / папка</span>
              <select class="scbc-select" data-scbc-move-parent></select>
            </label>

            <label class="scbc-field">
              <span class="scbc-field-label">
                Имя файла (slug)
                <span class="scbc-field-hint">ASCII: a-z, 0-9, -, _</span>
              </span>
              <input
                type="text"
                class="scbc-input scbc-input--mono"
                data-scbc-move-slug
                placeholder="article-slug"
                autocomplete="off"
                spellcheck={false}
              />
            </label>

            <div class="scbc-field">
              <span class="scbc-field-label">Итоговый путь</span>
              <div class="scbc-move-preview" data-scbc-move-preview></div>
            </div>

            <label class="scbc-field">
              <span class="scbc-field-label">Комментарий (необязательно)</span>
              <input
                type="text"
                class="scbc-input"
                data-scbc-move-reason
                placeholder="Например: перенос в раздел О сообществе"
                autocomplete="off"
              />
            </label>

            <div class="scbc-editor-alert" role="alert" data-scbc-move-error hidden>
              <span class="scbc-alert-text" data-scbc-move-error-text></span>
            </div>
          </div>
          <div class="scbc-delete-footer">
            <button type="button" class="scbc-btn scbc-btn--ghost" data-scbc-move-cancel>
              Отмена
            </button>
            <button type="button" class="scbc-btn scbc-btn--primary" data-scbc-move-confirm>
              Переместить
            </button>
          </div>
        </div>
      </dialog>

      {/* Toast Notification */}
      <div class="scbc-toast" role="status" aria-live="polite" data-scbc-toast hidden>
        <span class="scbc-toast-dot" aria-hidden="true"></span>
        <span class="scbc-toast-text" data-scbc-toast-text></span>
      </div>
    </div>
  )
}

ScbcEditor.css = style
ScbcEditor.afterDOMLoaded = script

export default (() => ScbcEditor) satisfies QuartzComponentConstructor
