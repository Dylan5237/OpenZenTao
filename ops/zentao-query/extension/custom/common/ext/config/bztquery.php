<?php
/* REST v2 先执行原生工作台权限检查，再进入只读控制器。 */
$config->my ??= new stdClass();
$config->my->groupPrivs['bztquery'] = 'work';
// 采集账号没有个人工作权限，控制器内部逐项检查 execution/task/bug/company 的原生权限。
$config->my->groupPrivs['bztcollect'] = 'index|index';
