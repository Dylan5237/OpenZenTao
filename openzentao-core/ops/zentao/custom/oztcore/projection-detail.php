<?php
declare(strict_types=1);

/** Native batch details that stay inside the already verified row scope. */
trait OztProjectionDetail
{
    private function deadlineEventLimit(): int
    {
        return 100;
    }

    /** Convert a non-zero ZenTao datetime into Unix milliseconds in Asia/Shanghai. */
    private function timestamp(?string $value): ?int
    {
        if ($value === null) return null;
        $value = trim($value);
        if (!preg_match('/\A(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)\z/', $value, $m)) return null;
        if ((int)$m[1] <= 1970 || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) return null;
        if ((int)$m[4] > 23 || (int)$m[5] > 59 || (int)$m[6] > 59) return null;
        $date = DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', $value, new DateTimeZone('Asia/Shanghai'));
        if ($date === false) return null;
        return $date->getTimestamp() * 1000;
    }

    /** ZenTao stores zero/empty dates for "no deadline"; other malformed values are gaps. */
    private function eventDay(?string $value, bool &$bad): ?string
    {
        $bad = false;
        if ($value === null) return null;
        $value = trim($value);
        if ($value === '') return null;
        if (preg_match('/\A(\d{4})/', $value, $m) && (int)$m[1] <= 1970) return null;
        $day = $this->day($value);
        if ($day === null) $bad = true;
        return $day;
    }

    /** Only a short plain-text comment attached to the same native action may be a reason. */
    private function deadlineReason(?string $raw): ?string
    {
        if ($raw === null) return null;
        $text = trim($raw);
        // Empty is proven blank. Null also covers legacy or unrepresentable evidence.
        if ($text === '') return '';
        if (preg_match('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', $text)) return null;
        if (str_contains($text, '<') || str_contains($text, '>')) return null;
        if (strip_tags($text) !== $text) return null;
        $chars = preg_split('//u', $text, -1, PREG_SPLIT_NO_EMPTY);
        if ($chars === false) return null;
        $units = 0;
        foreach ($chars as $char) {
            $units += strlen($char) === 4 ? 2 : 1;
            if ($units > 500) return null;
        }
        return $text;
    }

    /** The previous projection can still be in the PHP opcode cache during an upgrade. */
    private function taskDetails(array &$tasks, array $visibleAccounts, array $stories = [], array $deletedStoryVersions = []): void
    {
        if (!$tasks) return;
        $taskIds = $this->ids(array_keys($tasks));

        $teamRows = $this->rows('SELECT id,task,account,status,storyVersion,`order` AS teamOrder FROM ' . TABLE_TASKTEAM .
            " WHERE task IN ($taskIds) ORDER BY task,`order`,id");
        $rawTeamCount = $confirmedVersions = [];
        foreach ($teamRows as $r) {
            $taskId = (int)$r['task'];
            if (!isset($tasks[$taskId])) continue;
            $rawTeamCount[$taskId] = ($rawTeamCount[$taskId] ?? 0) + 1;
            if ($r['account'] === $this->account) $confirmedVersions[$taskId] = $r['storyVersion'];
            $account = $this->accountName($r['account']);
            $productId = (int)$tasks[$taskId]['productId'];
            $order = (int)$r['teamOrder'];
            if ($account === null || !isset($visibleAccounts[$productId][$account]) || $order < 0) {
                $tasks[$taskId]['gaps'][] = 'TASK_TEAM_PARTIAL';
                $tasks[$taskId]['gaps'][] = 'TASK_TEAM_UNVERIFIED';
                continue;
            }
            $tasks[$taskId]['team'][] = ['account' => $account, 'status' => (string)$r['status'], 'order' => $order];
        }
        foreach ($tasks as $taskId => &$task) {
            $story = $stories[$task['storyId']] ?? null;
            $latest = $story && $story['status'] === 'active'
                ? (int)$story['storyVersion'] : ($deletedStoryVersions[$taskId] ?? 0);
            $confirmed = (int)($confirmedVersions[$taskId] ?? $task['storyVersion'] ?? 0);
            if ($latest > $confirmed && !in_array($task['status'], ['cancel','closed'], true)) {
                $task['status'] = 'changed';
            }
            $mode = strtolower(trim((string)$task['mode']));
            if (in_array($mode, ['multi', 'linear'], true) && ($rawTeamCount[$taskId] ?? 0) === 0) {
                $task['gaps'][] = 'TASK_TEAM_UNVERIFIED';
            }
        }
        unset($task);

        // An id alone cannot distinguish a new assignment from newly visible history.
        $assignments = $this->noticeProduct === null
            ? 'SELECT objectID AS taskId, MAX(id) AS assignmentId FROM ' . TABLE_ACTION .
                " WHERE objectType='task' AND action='assigned' AND objectID IN ($taskIds) GROUP BY objectID"
            : 'SELECT a.objectID taskId,a.id assignmentId,a.date FROM ' . TABLE_ACTION . ' a JOIN
                (SELECT objectID, MAX(id) lastId FROM ' . TABLE_ACTION .
                " WHERE objectType='task' AND action IN ('assigned','opened') AND objectID IN ($taskIds) GROUP BY objectID)
                recent ON recent.lastId=a.id";
        foreach ($this->rows($assignments) as $r) {
            $taskId = (int)$r['taskId'];
            $assignmentId = (int)$r['assignmentId'];
            if (!isset($tasks[$taskId]) || $assignmentId < 1) continue;
            $tasks[$taskId]['assignmentId'] = $assignmentId;
            if ($this->noticeProduct !== null) $tasks[$taskId]['assignmentAt'] = $this->timestamp($r['date']);
        }

        $deadlineRows = $this->rows(
            'SELECT taskId,actionId,actor,actionDate,comment,oldDeadline,newDeadline,rn FROM (' .
            'SELECT a.objectID AS taskId, a.id AS actionId, a.actor AS actor, a.date AS actionDate, a.comment AS comment,' .
            ' h.`old` AS oldDeadline, h.`new` AS newDeadline,' .
            ' ROW_NUMBER() OVER (PARTITION BY a.objectID ORDER BY a.id, h.id) AS rn' .
            ' FROM ' . TABLE_ACTION . ' a JOIN ' . TABLE_HISTORY . " h ON h.action=a.id AND h.field='deadline'" .
            " WHERE a.objectType='task' AND a.objectID IN ($taskIds)" .
            ') deadlineHistory WHERE rn <= ' . ($this->deadlineEventLimit() + 1) .
            ' ORDER BY taskId,rn'
        );
        $events = [];
        $incomplete = [];
        foreach ($deadlineRows as $r) {
            $taskId = (int)$r['taskId'];
            if (!isset($tasks[$taskId])) continue;
            if ((int)$r['rn'] > $this->deadlineEventLimit()) {
                $incomplete[$taskId] = true;
                continue;
            }
            $actionId = (int)$r['actionId'];
            $at = $this->timestamp($r['actionDate']);
            if ($actionId < 1 || $at === null) {
                $incomplete[$taskId] = true;
                continue;
            }
            $badFrom = false;
            $badTo = false;
            $from = $this->eventDay($r['oldDeadline'], $badFrom);
            $to = $this->eventDay($r['newDeadline'], $badTo);
            if ($badFrom || $badTo || ($from === null && $to === null)) $incomplete[$taskId] = true;
            $events[$taskId][] = [
                'actionId' => $actionId,
                'actor' => $this->accountName($r['actor']),
                'at' => $at,
                'from' => $from,
                'to' => $to,
                'reason' => $this->deadlineReason($r['comment']),
            ];
        }
        foreach ($tasks as $taskId => &$task) {
            $list = $events[$taskId] ?? [];
            $broken = isset($incomplete[$taskId]);
            $count = count($list);
            for ($i = 1; $i < $count; $i++) {
                if ($list[$i - 1]['to'] !== $list[$i]['from']) $broken = true;
            }
            if ($count > 0 && $list[$count - 1]['to'] !== $task['deadline']) $broken = true;
            $task['deadlineEvents'] = $list;
            if ($broken) $task['gaps'][] = 'TASK_DEADLINE_HISTORY_INCOMPLETE';
            $task['revision'] = hash('sha256', json_encode([
                $task['revision'], $task['status'], $task['team'], $task['assignmentId'], $task['deadlineEvents'], $task['gaps'],
            ], JSON_THROW_ON_ERROR));
        }
        unset($task);
    }

    private function reviewConclusion(string $action, string $extra): ?string
    {
        $parts = explode('|', $extra);
        $first = strtolower(trim($parts[0]));
        $final = [
            'reviewpassed' => ['pass', 'active'],
            'reviewrejected' => ['reject'],
            'reviewclarified' => ['clarify'],
            'reviewreverted' => ['revert'],
        ];
        if (isset($final[$action])) {
            if (!in_array($first, $final[$action], true)) return 'invalid';
            return $first === 'active' ? 'pass' : $first;
        }
        if ($action === 'reviewed' && count($parts) >= 2 && strtolower(trim($parts[1])) === 'superreviewer') {
            if (in_array($first, ['pass', 'reject', 'clarify', 'revert'], true)) return $first;
            return 'invalid';
        }
        return null;
    }

    private function reviewVersion($value): ?int
    {
        if ($value === null) return null;
        $version = trim((string)$value);
        if (!preg_match('/\A[1-9]\d{0,9}\z/', $version)) return null;
        $number = (int)$version;
        return ($number >= 1 && $number <= 4294967295) ? $number : null;
    }

    /** Judge story.review only from the native storyreview rows and story actions of the current version. */
    private function storyReviews(array &$stories): void
    {
        if (!$stories) return;
        $storyIds = $this->ids(array_keys($stories));
        $reviews = [];
        foreach ($this->rows('SELECT r.story,r.version,r.reviewer,r.result,r.reviewDate FROM ' . TABLE_STORYREVIEW .
            ' r JOIN ' . TABLE_STORY . ' s ON s.id=r.story AND s.version=r.version' .
            " WHERE r.story IN ($storyIds) ORDER BY r.story,r.id") as $r) {
            $storyId = (int)$r['story'];
            if (!isset($stories[$storyId])) continue;
            $reviews[$storyId][] = $r;
        }
        $actions = [];
        foreach ($this->rows('SELECT id,objectID,action,extra,date AS actionDate FROM ' . TABLE_ACTION .
            " WHERE objectType='story' AND objectID IN ($storyIds)" .
            " AND action IN ('submitreview','reviewed','reviewpassed','reviewrejected','reviewclarified','reviewreverted','recalled','recalledchange')" .
            ' ORDER BY objectID,id') as $r) {
            $storyId = (int)$r['objectID'];
            if (!isset($stories[$storyId])) continue;
            $actions[$storyId][] = [
                'id' => (int)$r['id'],
                'action' => strtolower((string)$r['action']),
                'extra' => (string)$r['extra'],
                'at' => $this->timestamp($r['actionDate']),
            ];
        }
        $versionHistory = [];
        foreach ($this->rows('SELECT a.objectID AS storyId,a.id AS actionId,h.`new` AS newVersion,a.date AS actionDate FROM ' .
            TABLE_ACTION . ' a JOIN ' . TABLE_HISTORY . " h ON h.action=a.id AND h.field='version'" .
            " WHERE a.objectType='story' AND a.objectID IN ($storyIds) ORDER BY a.objectID,a.id") as $r) {
            $storyId = (int)$r['storyId'];
            if (!isset($stories[$storyId])) continue;
            $versionHistory[$storyId][] = [
                'id' => (int)$r['actionId'],
                'version' => $this->reviewVersion($r['newVersion']),
                'at' => $this->timestamp($r['actionDate']),
            ];
        }

        foreach ($stories as $storyId => &$story) {
            $version = max(0, (int)($story['storyVersion'] ?? 0));
            if ($version < 1) continue;
            $status = strtolower(trim((string)$story['status']));
            $rows = $reviews[$storyId] ?? [];
            $boundary = 0;
            $roundStartAt = null;
            if ($version > 1) {
                $boundary = null;
                $boundaryAt = null;
                foreach ($versionHistory[$storyId] ?? [] as $entry) {
                    if ($entry['version'] !== $version || $entry['id'] < 1) continue;
                    if ($boundary === null || $entry['id'] > $boundary) {
                        $boundary = $entry['id'];
                        $boundaryAt = $entry['at'];
                    }
                }
                if ($boundary === null || $boundaryAt === null) {
                    // A higher version without a matching version-history action has no current round.
                    $boundary = PHP_INT_MAX;
                } else {
                    $roundStartAt = $boundaryAt;
                }
            }
            $storyActions = $actions[$storyId] ?? [];
            if ($boundary !== PHP_INT_MAX) {
                foreach ($storyActions as $action) {
                    if (in_array($action['action'], ['submitreview', 'recalled', 'recalledchange'], true)
                        && $action['id'] > $boundary) {
                        $boundary = $action['id'];
                        $roundStartAt = $action['at'];
                    }
                }
            }
            $latestId = 0;
            $terminal = null;
            $roundTimeValid = true;
            if ($boundary !== PHP_INT_MAX) {
                if ($boundary > 0 && $roundStartAt === null) $roundTimeValid = false;
                foreach ($storyActions as $action) {
                    if ($action['id'] <= $boundary) continue;
                    $latestId = max($latestId, $action['id']);
                    if ($action['at'] === null) {
                        $roundTimeValid = false;
                        continue;
                    }
                    $conclusion = $this->reviewConclusion($action['action'], $action['extra']);
                    if ($conclusion !== null && ($terminal === null || $action['id'] > $terminal['id'])) {
                        $terminal = ['id' => $action['id'], 'conclusion' => $conclusion, 'at' => $action['at']];
                    }
                }
            }
            $latestIsTerminal = $terminal !== null && $terminal['id'] === $latestId;

            $rowCount = count($rows);
            $validRows = true;
            $allPass = $rowCount > 0;
            $allNonEmpty = $rowCount > 0;
            $anyReject = false;
            $anyClarify = false;
            $latestReviewAt = null;
            foreach ($rows as $r) {
                if ((int)$r['version'] !== $version || $this->accountName($r['reviewer']) === null) $validRows = false;
                $result = strtolower(trim((string)$r['result']));
                if ($result === '') {
                    $allPass = false;
                    $allNonEmpty = false;
                    continue;
                }
                if (!in_array($result, ['pass', 'reject', 'clarify', 'revert'], true)) {
                    $validRows = false;
                    $allPass = false;
                }
                if ($result !== 'pass') $allPass = false;
                if ($result === 'reject') $anyReject = true;
                if ($result === 'clarify') $anyClarify = true;
                $reviewAt = $this->timestamp($r['reviewDate']);
                if ($reviewAt === null) {
                    $validRows = false;
                } else {
                    if ($roundStartAt !== null && $reviewAt < $roundStartAt) $validRows = false;
                    if ($latestReviewAt === null || $reviewAt > $latestReviewAt) $latestReviewAt = $reviewAt;
                }
            }
            if ($terminal !== null && $latestReviewAt !== null && $latestReviewAt > $terminal['at']) $validRows = false;

            $result = 'unverified';
            $actionId = null;
            if ($status === 'reviewing' && $rowCount > 0 && $terminal === null) {
                $result = 'pending';
            } elseif ($roundTimeValid && $terminal !== null && $latestIsTerminal && $validRows) {
                $conclusion = $terminal['conclusion'];
                if ($conclusion === 'pass' && in_array($status, ['active', 'closed'], true) && $allPass) {
                    $result = 'pass';
                    $actionId = $terminal['id'];
                } elseif ($conclusion === 'reject' && $status === 'closed' && $allNonEmpty && $anyReject) {
                    $result = 'reject';
                    $actionId = $terminal['id'];
                } elseif ($conclusion === 'clarify' && in_array($status, ['draft', 'changing'], true)
                    && $rowCount > 0 && $anyClarify) {
                    $result = 'pending';
                    $actionId = $terminal['id'];
                }
            }
            $review = ['version' => $version, 'result' => $result, 'actionId' => $actionId];
            $story['review'] = $review;
            $story['revision'] = hash('sha256', json_encode([$story['revision'], $review], JSON_THROW_ON_ERROR));
        }
        unset($story);
    }
}
