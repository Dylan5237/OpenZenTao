<?php
declare(strict_types=1);

trait OztNativeAccess
{
    private function can(string $module, string $method): bool
    {
        return $this->privileges[$module][$method] ??= (bool)commonModel::getUserPriv($module, $method);
    }

    private function scope(string $kind): array
    {
        return $this->scopes[$kind] ?? $this->fail(403, 'scope_unavailable');
    }

    private bool $missingExecutionScope = false;

    private function authorize(bool $includeRows): string
    {
        $account = $this->account;
        $app = $this->app;
        $user = $app->control->loadModel('user');
        $rights = $user->authorize($account);
        $allowed = $this->can('my', 'work');
        if ($rights !== $app->user->rights || !$allowed || $user->checkLocked($account)) {
            $this->fail(403, 'native_feature_policy_changed');
        }
        $view = $this->liveView($user, $rights);
        $models = ['products' => 'product', 'projects' => 'project', 'sprints' => 'execution'];
        foreach ($models as $key => $module) {
            $model = $app->control->loadModel($module);
            $visible = $this->viewIds($view->$key);
            if ($visible !== $this->viewIds($app->user->view->$key)) $this->fail(403, 'native_object_policy_changed');
            foreach ($visible as $id) {
                if (!$model->checkPriv($id)) $this->fail(403, 'native_scope_denied');
            }
            $this->scopes[$key] = $visible;
        }
        $products = $this->ids($this->scopes['products']);
        $projects = $this->ids($this->scopes['projects']);
        $sprints = $this->ids($this->scopes['sprints']);
        $this->scopes['products'] = array_map('intval', array_column($this->rows('SELECT id FROM ' . TABLE_PRODUCT .
            " WHERE id IN ($products) AND deleted='0' AND FIND_IN_SET('rnd',vision) ORDER BY id"), 'id'));
        $roots = $this->rows('SELECT id,type,project,auth FROM ' . TABLE_PROJECT .
            " WHERE deleted='0' AND isTpl='0' AND vision='rnd'
                AND ((type='project' AND id IN ($projects)) OR (type IN ('sprint','stage','kanban') AND id IN ($sprints))) ORDER BY id");
        $current = [];
        foreach ($roots as $root) {
            if ($root['type'] !== 'project') continue;
            $id = (int)$root['id'];
            // Bug 按产品采集；项目集只约束任务与执行，不会删掉同产品在其他可见项目中的 Bug。
            $current[$id] = $id;
            if ($root['auth'] === 'reset') $this->checkProjectFeatures($id);
        }
        $this->scopes['projects'] = array_values($current);
        $this->scopes['sprints'] = [];
        foreach ($roots as $root) {
            if ($root['type'] === 'project') continue;
            if (!isset($current[$root['project']])) $this->missingExecutionScope = true;
            else $this->scopes['sprints'][] = (int)$root['id'];
        }
        // Notification reads narrow the already checked employee view. Never infer a task's
        // product merely from the execution, which can be linked to several products.
        if ($this->noticeProduct !== null) {
            $product = $this->noticeProduct;
            if (!in_array($product, $this->scopes['products'], true)) $this->fail(403, 'native_scope_denied');
            $this->scopes['products'] = [$product];
            $visible = $this->ids($this->scopes['sprints']);
            $this->scopes['sprints'] = array_map('intval', array_column($this->rows(
                'SELECT DISTINCT project FROM ' . TABLE_PROJECTPRODUCT .
                " WHERE product=? AND project IN ($visible) ORDER BY project", [$product]), 'project'));
        }
        return $this->revision($includeRows);
    }

    private function viewIds(string $value): array
    {
        if (!preg_match('/\A[0-9,]*\z/', $value)) $this->fail(403, 'native_view_invalid');
        $ids = array_values(array_unique(array_filter(array_map('intval', explode(',', $value)))));
        sort($ids, SORT_NUMERIC);
        return $ids;
    }

    /**
     * 22.6 的 grantUserView 在缓存过期时会落表。这里仅调用原生计算步骤，跳过更新
     * userview 的部分，不依赖其秒级失效时间。固定方法与参数，无客户端可选的方法名。
     * 部署时核验 22.6 版本，任何原生签名变化都终止读取。
     */
    private function liveView(object $user, array $rights): object
    {
        $account = $this->account;
        [$products, $projects, $programs, $sprints, $teams, $white, $stakeholders] =
            (new ReflectionMethod($user, 'initViewObjects'))->invoke($user, $account);
        $manage = (new ReflectionMethod($user, 'getManageListGroupByType'))->invoke($user, $account);
        $holders = $this->app->control->loadModel('stakeholder');
        $view = (object)['account' => $account];
        $view->programs = (new ReflectionMethod($user, 'getProgramView'))->invoke($user, $account, $programs, $manage,
            $stakeholders, $white, $holders->getParentStakeholderGroup(array_keys($programs)));
        $view->products = (new ReflectionMethod($user, 'getProductView'))->invoke($user, $account, $products, $manage, $white);
        $view->projects = (new ReflectionMethod($user, 'getProjectView'))->invoke($user, $account, $projects, $manage,
            $teams, $stakeholders, $white, $holders->getParentStakeholderGroup(array_keys($projects)));
        $view->sprints = (new ReflectionMethod($user, 'getSprintView'))->invoke($user, $account, $sprints, $manage,
            $teams, $stakeholders, $white, $holders->getParentStakeholderGroup(array_keys($sprints)));
        $project = $this->app->control->loadModel('project');
        $product = $this->app->control->loadModel('product');
        $view->products .= ',' . implode(',', array_keys($product->getListByAcl('open')));
        $view->programs .= ',' . implode(',', array_keys($project->getListByAclAndType('open', 'program')));
        $view->projects .= ',' . implode(',', array_keys($project->getListByAclAndType('open', 'project')));
        return (new ReflectionMethod($user, 'mergeAclsToUserView'))->invoke($user, $account, $view, $rights['acls'], $rights['projects']);
    }

    private array $deniedProjects = [];

    private function checkProjectFeatures(int $project): void
    {
        $current = $this->app->user;
        try {
            $this->app->control->loadModel('common')->resetProjectPriv($project);
            foreach (['task.view', 'task.create', 'task.edit', 'task.assignTo', 'build.view', 'build.browse', 'execution.task', 'execution.view', 'project.view', 'project.bug', 'bug.browse', 'bug.view', 'release.browse', 'release.view'] as $privilege) {
                [$module, $method] = explode('.', $privilege);
                if (!commonModel::getUserPriv($module, $method)) $this->deniedProjects[$privilege][$project] = true;
            }
        } finally {
            $this->app->user = $current;
        }
    }

    private function projectCan(int $project, string $module, string $method): bool
    {
        return $this->can($module, $method) && !isset($this->deniedProjects["$module.$method"][$project]);
    }

    /** 不输出授权表或对象指纹明细。用户、功能、团队、白名单和可见对象归属在交付前重新核对。 */
    private function revision(bool $includeObjects = true): string
    {
        $account = $this->account;
        $app = $this->app;
        $user = $app->control->loadModel('user');
        $profile = $this->rows('SELECT id,account,visions,locked FROM ' . TABLE_USER .
            " WHERE account=? AND deleted='0' AND FIND_IN_SET('rnd',visions)", [$account]);
        if (count($profile) !== 1 || (int)$profile[0]['id'] !== (int)$app->user->id
            || $profile[0]['account'] !== $account || $user->checkLocked($account)) $this->fail(403, 'native_account_inactive');
        $rights = $user->authorize($account);
        if ($rights !== $app->user->rights) $this->fail(403, 'native_feature_policy_changed');
        $hash = hash_init('sha256');
        hash_update($hash, json_encode([$profile, $rights, $this->scopes], JSON_THROW_ON_ERROR));
        foreach ([
            'SELECT id,admins,deleted FROM ' . TABLE_COMPANY . ' ORDER BY id',
            'SELECT id,root,type FROM ' . TABLE_TEAM . ' WHERE account=? ORDER BY id',
            'SELECT id,objectType,objectID,type,source FROM ' . TABLE_ACL . ' WHERE account=? ORDER BY id',
            'SELECT id,objectType,objectID,deleted FROM ' . TABLE_STAKEHOLDER . ' WHERE user=? ORDER BY id',
            'SELECT id,programs,projects,products,executions FROM ' . TABLE_PROJECTADMIN . ' WHERE account=? ORDER BY id',
            'SELECT g.id,g.project,g.acl,g.vision,gp.module,gp.method FROM ' . TABLE_USERGROUP . ' ug JOIN ' . TABLE_GROUP .
                ' g ON g.id=ug.group LEFT JOIN ' . TABLE_GROUPPRIV . ' gp ON gp.group=g.id WHERE ug.account=? AND g.project<>0 ORDER BY ug.id,gp.id',
            'SELECT id,program,acl,PO,QD,RD,reviewer,PMT,feedback,ticket,createdBy,vision,shadow,deleted FROM ' . TABLE_PRODUCT . ' ORDER BY id',
            'SELECT id,project,parent,path,multiple,type,acl,auth,openedBy,PM,PO,QD,RD,vision,isTpl,deleted FROM ' . TABLE_PROJECT . ' ORDER BY id',
            'SELECT id,project,product,branch FROM ' . TABLE_PROJECTPRODUCT . ' ORDER BY id',
        ] as $sql) {
            hash_update($hash, json_encode($this->rows($sql, str_contains($sql, '?') ? [$account] : []), JSON_THROW_ON_ERROR));
        }
        if ($this->noticeProduct !== null) {
            // Derive only this employee's unambiguous aliases. Never export the directory.
            $self = $this->rows('SELECT account,realname FROM ' . TABLE_USER . " WHERE account=? AND deleted='0'", [$account]);
            $this->feedbackKeys = [];
            foreach (array_unique([$account, trim((string)($self[0]['realname'] ?? ''))]) as $alias) {
                if ($alias === '' || preg_match('/[,，、;；\/|\p{C}]/u', $alias)) continue;
                $owners = $this->rows('SELECT account FROM ' . TABLE_USER .
                    " WHERE TRIM(account)=? OR TRIM(realname)=?", [$alias, $alias]);
                if (count($owners) === 1 && $owners[0]['account'] === $account) $this->feedbackKeys[] = $alias;
            }
            hash_update($hash, json_encode($this->feedbackKeys, JSON_THROW_ON_ERROR));
        }
        $this->policyEpoch = hash_final(hash_copy($hash));
        if (!$includeObjects) return $this->policyEpoch;
        // 对象归属变化不会总是触发 userview 时间更新。分段计算指纹，避免 GROUP_CONCAT
        // 截断；数据库发出任意警告时 rows() 仍会拒绝本次读取。
        $products = $this->ids($this->scope('products'));
        $sprints = $this->ids($this->scope('sprints'));
        $proofs = [];
        foreach ([
            [TABLE_STORY, 'id,product,branch,parent,path,type,version,vision,deleted,openedBy,assignedTo,status,stage,category,title,linkStories,linkRequirements,lastEditedDate,reviewedBy,reviewedDate', "product IN ($products)"],
            [TABLE_TASK, 'id,project,execution,story,parent,module,vision,isTpl,deleted,openedBy,assignedTo,status,mode,type,name,isParent,deadline,estStarted,estimate,consumed,`left`,storyVersion,lastEditedDate,closedReason,finishedBy', "execution IN ($sprints)"],
            [TABLE_PRODUCTPLAN, 'id,product,parent,branch,deleted,status,title,`begin`,`end`', "product IN ($products)"],
            [TABLE_PLANSTORY, 'id,plan,story', "plan IN (SELECT id FROM " . TABLE_PRODUCTPLAN . " WHERE product IN ($products))"],
            [TABLE_PROJECTSTORY, 'id,project,story,product,branch', "product IN ($products)"],
            [TABLE_BUG, 'id,product,project,execution,story,task,deleted,openedBy,assignedTo,status,resolution,resolvedBuild,severity,title,feedbackBy,resolvedBy,openedDate', "product IN ($products)"],
            [TABLE_RELEASE, 'id,project,product,branch,build,deleted,name,status,releasedDate,bugs', "product IN ($products)"],
            [TABLE_BUILD, 'id,project,product,branch,execution,deleted,name,bugs', "product IN ($products)"],
            [TABLE_TEAM, 'id,root,type,account,limited', "type='execution' AND root IN ($sprints)"],
            [TABLE_USER, 'id,account,realname,deleted', "account IN (SELECT account FROM " . TABLE_TEAM . " WHERE type='execution' AND root IN ($sprints))"],
            [TABLE_PROJECT, 'id,name,status,`begin`,`end`', "id IN ($sprints)"],
            [TABLE_PRODUCT, 'id,name,status,type', "id IN ($products)"],
            [TABLE_STORYSPEC, 'id,story,version,SHA2(spec,256),SHA2(verify,256)',
                "(story,version) IN (SELECT id,version FROM " . TABLE_STORY . " WHERE product IN ($products))"],
            [TABLE_RELATION, 'id,AType,AID,BType,BID,relation', "relation IN ('linkedto','linkedfrom') AND (AID IN (SELECT id FROM " . TABLE_STORY . " WHERE product IN ($products)) OR BID IN (SELECT id FROM " . TABLE_STORY . " WHERE product IN ($products)))"],
            [TABLE_MODULE, 'id,root,parent,type,deleted', "root IN ($products) AND type='story'"],
        ] as $index => [$table, $fields, $where]) {
            $proofs[] = "SELECT $index source, FLOOR(id/1000) bucket,
                SHA2(GROUP_CONCAT(SHA2(JSON_ARRAY($fields),256) ORDER BY id SEPARATOR ';'),256) digest
                FROM $table WHERE $where GROUP BY bucket";
        }
        $proofs[] = "SELECT 15 source, FLOOR(tt.id/1000) bucket,
            SHA2(GROUP_CONCAT(SHA2(JSON_ARRAY(tt.id,tt.task,tt.account,tt.status,tt.storyVersion,tt.`order`),256) ORDER BY tt.id SEPARATOR ';'),256) digest
            FROM " . TABLE_TASKTEAM . " tt
            WHERE tt.task IN (SELECT t.id FROM " . TABLE_TASK . " t WHERE t.execution IN ($sprints)) GROUP BY bucket";
        $proofs[] = "SELECT 16 source, FLOOR(r.id/1000) bucket,
            SHA2(GROUP_CONCAT(SHA2(JSON_ARRAY(r.id,r.story,r.version,r.reviewer,r.result,r.reviewDate),256) ORDER BY r.id SEPARATOR ';'),256) digest
            FROM " . TABLE_STORYREVIEW . " r
            WHERE r.story IN (SELECT s.id FROM " . TABLE_STORY . " s WHERE s.product IN ($products)) GROUP BY bucket";
        $assignment = $this->noticeProduct === null ? "a.action='assigned'" : "a.action IN ('assigned','opened')";
        $proofs[] = "SELECT 17 source, FLOOR(a.id/1000) bucket,
            SHA2(GROUP_CONCAT(SHA2(JSON_ARRAY(a.id,a.objectType,a.objectID,a.actor,a.action,a.date,a.comment,a.extra),256) ORDER BY a.id SEPARATOR ';'),256) digest
            FROM " . TABLE_ACTION . " a
            WHERE a.objectType='task' AND a.objectID IN (SELECT t.id FROM " . TABLE_TASK . " t WHERE t.execution IN ($sprints))
                AND ($assignment OR EXISTS (SELECT 1 FROM " . TABLE_HISTORY . " h WHERE h.action=a.id AND h.field='deadline'))
            GROUP BY bucket";
        $proofs[] = "SELECT 18 source, FLOOR(a.id/1000) bucket,
            SHA2(GROUP_CONCAT(SHA2(JSON_ARRAY(a.id,a.objectType,a.objectID,a.actor,a.action,a.date,a.comment,a.extra),256) ORDER BY a.id SEPARATOR ';'),256) digest
            FROM " . TABLE_ACTION . " a
            WHERE a.objectType='story' AND a.objectID IN (SELECT s.id FROM " . TABLE_STORY . " s WHERE s.product IN ($products))
                AND a.action IN ('submitreview','reviewed','reviewpassed','reviewrejected','reviewclarified','reviewreverted','recalled','recalledchange')
            GROUP BY bucket";
        $proofs[] = "SELECT 19 source, FLOOR(h.id/1000) bucket,
            SHA2(GROUP_CONCAT(SHA2(JSON_ARRAY(h.id,h.action,h.field,h.`old`,h.`new`),256) ORDER BY h.id SEPARATOR ';'),256) digest
            FROM " . TABLE_ACTION . " a JOIN " . TABLE_HISTORY . " h ON h.action=a.id AND h.field='deadline'
            WHERE a.objectType='task'
                AND a.objectID IN (SELECT t.id FROM " . TABLE_TASK . " t WHERE t.execution IN ($sprints)) GROUP BY bucket";
        $proofs[] = "SELECT 20 source, FLOOR(h.id/1000) bucket,
            SHA2(GROUP_CONCAT(SHA2(JSON_ARRAY(h.id,h.action,h.field,h.`old`,h.`new`,a.objectID,a.date),256) ORDER BY h.id SEPARATOR ';'),256) digest
            FROM " . TABLE_ACTION . " a JOIN " . TABLE_HISTORY . " h ON h.action=a.id AND h.field='version'
            WHERE a.objectType='story'
                AND a.objectID IN (SELECT s.id FROM " . TABLE_STORY . " s WHERE s.product IN ($products)) GROUP BY bucket";
        $digests = $this->rows(implode(' UNION ALL ', $proofs) . ' ORDER BY source,bucket', [], true);
        foreach ($digests as $digest) {
            if (strlen((string)$digest['digest']) !== 64) $this->fail(503, 'invalid_scope_digest');
            hash_update($hash, $digest['source'] . '/' . $digest['bucket'] . '/' . $digest['digest']);
        }
        return hash_final($hash);
    }
}
