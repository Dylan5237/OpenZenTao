<?php
class myMy extends my
{
    public function oztcore()
    {
        require_once dirname(__DIR__, 3) . '/oztcore/read.php';
        OztNative::run($this->app);
    }
}
