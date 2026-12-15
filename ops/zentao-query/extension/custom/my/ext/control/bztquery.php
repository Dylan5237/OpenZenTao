<?php
class myMy extends my
{
    public function bztquery()
    {
        require_once dirname(__DIR__, 3) . '/bztquery/read.php';
        BztQuery::run($this->app);
    }
}
