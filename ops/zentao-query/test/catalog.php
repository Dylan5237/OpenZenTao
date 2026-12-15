<?php
declare(strict_types=1);
if (!defined('TABLE_PLANSTORY')) define('TABLE_PLANSTORY', 'zt_planstory');
if (!defined('TABLE_PRODUCTPLAN')) define('TABLE_PRODUCTPLAN', 'zt_productplan');
if (!defined('TABLE_DEPT')) define('TABLE_DEPT', 'zt_dept');
if (!defined('TABLE_USER')) define('TABLE_USER', 'zt_user');
if (!defined('TABLE_STORY')) define('TABLE_STORY', 'zt_story');
if (!defined('TABLE_PRODUCT')) define('TABLE_PRODUCT', 'zt_product');
if (!trait_exists('BztQueryCatalog')) require __DIR__ . '/../extension/custom/bztquery/catalog.php';

final class PlanHarness
{
    use BztQueryCatalog { plans as public readPlans; directory as public readDirectory; }

    private function can(string $module, string $method): bool { return true; }
    private function storyAllowed(string $type): bool { return $type === 'story'; }
    private function scope(string $kind): array { return [1]; }
    private function ids(array $ids): string { return '1'; }
    private function rows(string $sql): array
    {
        if (str_contains($sql, TABLE_DEPT) && !str_ends_with($sql, 'ORDER BY grade DESC,`order`')) {
            throw new RuntimeException('Department order differs from 22.6 getDataStructure');
        }
        if (!str_contains($sql, TABLE_PLANSTORY)) return [['id' => 10], ['id' => 11]];
        if (preg_match('/\bp\.branch\s*=\s*0\b/', $sql)) throw new RuntimeException('MariaDB warning 1292 on empty or comma-delimited varchar');
        $links = [];
        foreach ([
            [10, '', 0, 'normal'], [10, '0', 0, 'normal'], [10, '1,10', 10, 'branch'],
            [11, '', 0, 'branch'], [11, '10,11', 1, 'branch'], [11, '', 2, 'normal'],
        ] as $i => [$plan, $planBranches, $storyBranch, $productType]) {
            $links[] = compact('plan', 'planBranches', 'storyBranch', 'productType') +
                ['story' => 20 + $i, 'verified' => 1, 'deleted' => 0, 'type' => 'story'];
        }
        return $links;
    }
}
(new PlanHarness())->readDirectory();
$result = (new PlanHarness())->readPlans();
if (array_column($result['links'], 'story') !== [20, 21, 22]
    || !empty($result['plans'][0]['incomplete']) || empty($result['plans'][1]['incomplete'])) {
    throw new RuntimeException('Incorrect product plan branch proof');
}
echo "PASS plan branches\n";
