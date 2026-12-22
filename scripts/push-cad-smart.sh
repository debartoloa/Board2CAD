#!/usr/bin/env bash
# Smart Push CAD — Push only new or more-recently-modified files in cad/starfinder-enclosure
# Usage:
#   ./scripts/push-cad-smart.sh [--dry-run] [--target <dir>]

set -euo pipefail

DRY_RUN=0
TARGET_DIR="${CAD_TARGET_DIR:-cad/starfinder-enclosure}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run|-n)
      DRY_RUN=1
      shift
      ;;
    --target)
      if [[ $# -lt 2 ]]; then
        echo "[ERRORE] Argomento mancante dopo --target. Esempio: --target cad/starfinder-enclosure" >&2
        exit 1
      fi
      TARGET_DIR="$2"
      shift 2
      ;;
    -h|--help)
      echo "Uso: $0 [--dry-run] [--target <cartella>]"
      echo "Default target: cad/starfinder-enclosure"
      exit 0
      ;;
    *)
      echo "[ERRORE] Opzione non riconosciuta: $1. Usa --dry-run o --target <cartella>." >&2
      exit 1
      ;;
  esac
done

echo "[ATTESA] Verifica repository Git e branch corrente..."
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "[ERRORE] La cartella corrente non è un repository Git valido." >&2
  exit 1
fi

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

BRANCH="$(git branch --show-current)"
if [[ -z "$BRANCH" ]]; then
  echo "[ERRORE] Impossibile determinare il branch corrente (HEAD staccato / detached HEAD)." >&2
  exit 1
fi

if ! git remote get-url origin >/dev/null 2>&1; then
  echo "[ERRORE] Remote 'origin' non configurato nel repository Git." >&2
  exit 1
fi

echo "[ATTESA] Fetch da origin/${BRANCH} in corso..."
if ! FETCH_ERR="$(git fetch origin "$BRANCH" 2>&1)"; then
  echo "[ERRORE] git fetch origin ${BRANCH} fallito. Causa: ${FETCH_ERR}" >&2
  echo "[SUGGERIMENTO] Verifica connessione Internet, DNS/firewall o credenziali GitHub." >&2
  exit 1
fi

if ! git rev-parse --verify "origin/${BRANCH}" >/dev/null 2>&1; then
  echo "[ERRORE] Il riferimento remoto origin/${BRANCH} non esiste dopo il fetch." >&2
  exit 1
fi

if [[ ! -d "$TARGET_DIR" ]]; then
  echo "[ERRORE] La cartella target '${TARGET_DIR}' non esiste in ${REPO_ROOT}." >&2
  echo "[SUGGERIMENTO] Crea la cartella e inserisci i file CAD/3D oppure specifica un altro percorso con --target <cartella>." >&2
  exit 1
fi

echo "[ATTESA] Analisi file in '${TARGET_DIR}' rispetto a origin/${BRANCH}..."

SELECTED_FILES=()
SELECTED_REASONS=()

file_mtime_epoch() {
  local f="$1"
  if stat -c %Y "$f" >/dev/null 2>&1; then
    stat -c %Y "$f"
  else
    stat -f %m "$f"
  fi
}

while IFS= read -r -d '' file_path; do
  rel_path="${file_path#./}"
  reason=""

  if ! git cat-file -e "origin/${BRANCH}:${rel_path}" 2>/dev/null; then
    reason="NEW (assente su origin/${BRANCH})"
  elif ! git diff --quiet "origin/${BRANCH}" -- "$rel_path" 2>/dev/null; then
    reason="MODIFIED (contenuto diverso da origin/${BRANCH})"
  else
    local_mtime="$(file_mtime_epoch "$rel_path" 2>/dev/null || echo 0)"
    remote_ts="$(git log -1 --format=%ct "origin/${BRANCH}" -- "$rel_path" 2>/dev/null || echo 0)"
    if [[ -n "$remote_ts" && "$local_mtime" -gt "$remote_ts" ]]; then
      reason="NEWER_MTIME (mtime locale più recente dell'ultimo commit remoto)"
    fi
  fi

  if [[ -n "$reason" ]]; then
    SELECTED_FILES+=("$rel_path")
    SELECTED_REASONS+=("$reason")
  fi
done < <(find "./${TARGET_DIR}" -type f -print0 | sort -z)

if [[ ${#SELECTED_FILES[@]} -eq 0 ]]; then
  echo "[OK] Nessun file CAD nuovo o più recente in '${TARGET_DIR}' rispetto a origin/${BRANCH}."
  exit 0
fi

echo ""
echo "=== FILE CAD SELEZIONATI (${#SELECTED_FILES[@]}) ==="
for i in "${!SELECTED_FILES[@]}"; do
  printf "  - %s  [%s]\n" "${SELECTED_FILES[$i]}" "${SELECTED_REASONS[$i]}"
done
echo "======================================"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[DRY-RUN] Anteprima completata: nessun git add / commit / push eseguito."
  exit 0
fi

echo "[ATTESA] Staging file selezionati (git add)..."
if ! ADD_ERR="$(git add -- "${SELECTED_FILES[@]}" 2>&1)"; then
  echo "[ERRORE] git add fallito. Causa: ${ADD_ERR}" >&2
  exit 1
fi

if git diff --cached --quiet -- "${SELECTED_FILES[@]}"; then
  echo "[INFO] I file selezionati risultavano più recenti per solo mtime ma con contenuto identico a HEAD: nessun commit necessario."
  exit 0
fi

COMMIT_MSG="chore(cad): smart push ${#SELECTED_FILES[@]} file(s) in ${TARGET_DIR}"
echo "[ATTESA] Creazione commit: '${COMMIT_MSG}'..."
if ! COMMIT_ERR="$(git commit -m "$COMMIT_MSG" -- "${SELECTED_FILES[@]}" 2>&1)"; then
  echo "[ERRORE] git commit fallito. Causa: ${COMMIT_ERR}" >&2
  exit 1
fi

echo "[ATTESA] Push verso origin/${BRANCH} in corso..."
if ! PUSH_ERR="$(git push origin "$BRANCH" 2>&1)"; then
  echo "[ERRORE] git push origin ${BRANCH} fallito. Causa: ${PUSH_ERR}" >&2
  echo "[SUGGERIMENTO] Esegui 'git pull --rebase origin ${BRANCH}' se il remoto ha commit più recenti." >&2
  exit 1
fi

echo "[OK] Smart Push CAD completato con successo (${#SELECTED_FILES[@]} file inviati su origin/${BRANCH})."
